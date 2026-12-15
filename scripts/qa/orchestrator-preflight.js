"use strict";
/*
 * orchestrator-preflight — prepare and validate the workspace before any
 * orchestrator worker or verifier spawn.
 *
 * Deterministic checks: worktree/cwd/branch integrity, birth-token worktree
 * leases, clean tree, safe origin/main sync with baseSha re-derivation,
 * harness freshness, and the child-process environment contract.
 */

const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");
const lease = require("./lease-lib");
const lib = require("./orchestrator-lib");
const artifactVerify = require("./artifact-verify-lib");

const WORKER_LEASE_TTL_MS = 2 * 60 * 1000;
const WORKER_HEARTBEAT_MS = 15 * 1000;

function git(root, args, opts = {}) {
  const r = spawnSync("git", args, {
    cwd: opts.cwd || root,
    encoding: "utf8",
    timeout: opts.timeout || 20000,
  });
  return { ok: r.status === 0, status: r.status, out: (r.stdout || "").trim(), raw: r.stdout || "", err: (r.stderr || "").trim() };
}

function leaseDir(root) {
  return path.join(root, ".serve", "orchestrator", "leases");
}

function leaseId(jobOrId) {
  if (typeof jobOrId === "string") return jobOrId;
  if (!jobOrId) return "unknown";
  return String(jobOrId.id || jobOrId.feature || "unknown");
}

function leasePath(root, jobOrId) {
  return path.join(leaseDir(root), `${leaseId(jobOrId)}.json`);
}

function readWorkerLeases(root) {
  const dir = leaseDir(root);
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const name of fs.readdirSync(dir)) {
    if (!name.endsWith(".json")) continue;
    try {
      const rec = JSON.parse(fs.readFileSync(path.join(dir, name), "utf8"));
      out.push({ file: path.join(dir, name), name, ...rec });
    } catch (_) {
      out.push({ file: path.join(dir, name), name, invalid: true });
    }
  }
  return out;
}

function readWorkerLease(root, jobOrId) {
  try {
    return JSON.parse(fs.readFileSync(leasePath(root, jobOrId), "utf8"));
  } catch (_) {
    return null;
  }
}

function acquireWorkerLease(root, job, opts = {}) {
  const dir = leaseDir(root);
  fs.mkdirSync(dir, { recursive: true });
  const now = typeof opts.now === "number" ? opts.now : Date.now();
  const pid = Number.isInteger(opts.pid) ? opts.pid : process.pid;
  const tok = lease.birthToken(pid);
  const rec = {
    jobId: leaseId(job),
    feature: job.feature || null,
    worktree: opts.worktree || job.worktree || null,
    holder: opts.holder || `worker-${leaseId(job)}-pid${pid}`,
    pid,
    bootId: tok.bootId,
    procStart: tok.procStart,
    startedAt: now,
    heartbeatAt: now,
    ttlMs: opts.ttlMs || WORKER_LEASE_TTL_MS,
  };
  fs.writeFileSync(leasePath(root, job), JSON.stringify(rec, null, 2), "utf8");
  return rec;
}

function heartbeatWorkerLease(root, job, opts = {}) {
  const rec = readWorkerLease(root, job);
  if (!rec) return { ok: false, reason: "absent" };
  rec.heartbeatAt = typeof opts.now === "number" ? opts.now : Date.now();
  fs.writeFileSync(leasePath(root, job), JSON.stringify(rec, null, 2), "utf8");
  return { ok: true, lease: rec };
}

function releaseWorkerLease(root, job) {
  try {
    fs.rmSync(leasePath(root, job), { force: true });
    return { ok: true };
  } catch (err) {
    return { ok: false, reason: err.message };
  }
}

function workerLeaseLive(rec, opts = {}) {
  if (!rec) return false;
  const ttl = rec.ttlMs || opts.ttlMs || WORKER_LEASE_TTL_MS;
  return lease.leaseStatus(rec, { now: opts.now, maxAgeMs: ttl }).live;
}

function sameDir(a, b) {
  if (!a || !b) return false;
  const x = path.resolve(String(a));
  const y = path.resolve(String(b));
  return process.platform === "win32" ? x.toLowerCase() === y.toLowerCase() : x === y;
}

/* Detect another live orchestrator worker lease or interactive session lease
 * targeting this worktree. */
function checkWorktreeLeases(root, job, worktree, opts = {}) {
  const now = typeof opts.now === "number" ? opts.now : Date.now();
  const selfId = leaseId(job);
  for (const rec of readWorkerLeases(root)) {
    if (rec.invalid) continue;
    if (String(rec.jobId || rec.name).replace(/\.json$/, "") === selfId) continue;
    if (rec.worktree && !sameDir(rec.worktree, worktree)) continue;
    if (!rec.worktree && job && rec.feature && rec.feature !== job.feature) continue;
    if (workerLeaseLive(rec, { now, ttlMs: rec.ttlMs })) {
      return { held: true, holder: rec.holder || rec.jobId || rec.name, source: "orchestrator" };
    }
  }
  const sessionsRoot = lease.controlRoot ? root : root;
  let sessions = [];
  try {
    sessions = lease.readLeases(sessionsRoot);
  } catch (_) {
    sessions = [];
  }
  for (const rec of sessions) {
    const status = lease.leaseStatus(rec, { now });
    if (!status.live) continue;
    const sid = rec.sessionID || String(rec.name || "").replace(/\.json$/, "");
    const wt = lease.readWorktree(sessionsRoot, sid) || rec.worktree || null;
    if (!wt || !sameDir(wt, worktree)) continue;
    if (opts.selfSessionId && sid === opts.selfSessionId) continue;
    return { held: true, holder: rec.sessionID || sid, source: "session" };
  }
  return { held: false, holder: null };
}

function isIgnoredDirty(p, job, opts = {}) {
  const norm = lib.normalizePath(p);
  const ignore = [".serve/orchestrator/**", ".serve/sessions/**", ".serve/*.pid"];
  if (opts.ignore) ignore.push(...opts.ignore);
  if (job) {
    const id = String(job.feature || "").toUpperCase();
    const slug = String(job.slug || id.toLowerCase()).toLowerCase();
    if (id) {
      ignore.push(`.agents/features/${slug}/**`, `.agents/QA-plans/${id}.md`, `.agents/qa-plans/${id}.md`, `.agents/handoffs/${id}.md`);
      ignore.push(`.agents/QA-PLANS/${id}.MD`, `.agents/HANDOFFS/${id}.MD`);
    }
  }
  return ignore.some((glob) => lib.globMatches(glob, norm));
}

function statusPaths(root) {
  const st = git(root, ["status", "--porcelain", "--untracked-files=all"]);
  if (!st.ok) return null;
  return String(st.raw || st.out || "")
    .split(/\r?\n/)
    .filter((line) => line.trim())
    .map((line) => lib.normalizePath(line.slice(3).replace(/^"|"$/g, "")))
    .filter(Boolean);
}

function dirtyPaths(root, job, opts = {}) {
  const all = statusPaths(root);
  if (all === null) return null;
  return all.filter((p) => !isIgnoredDirty(p, job, opts));
}

/* Feature-doc edits are deliberately kept out of `dirtyPaths` for the owning
 * job, but git itself still sees them as unstaged changes and refuses to
 * rebase/merge. Stash every real working-tree change before syncing and put
 * it back afterwards so those docs survive the sync (F-371). */
function stashLocalChanges(root) {
  const before = git(root, ["rev-parse", "--verify", "stash@{0}"]);
  const push = git(root, ["stash", "push", "--include-untracked", "--message", "agent-harness preflight sync"]);
  if (!push.ok) return { ok: false, created: false, error: (push.err || push.out || "").split(/\r?\n/)[0] };
  const after = git(root, ["rev-parse", "--verify", "stash@{0}"]);
  const created = Boolean(after.ok && after.out && after.out !== before.out);
  return { ok: true, created };
}

function restoreLocalChanges(root) {
  const pop = git(root, ["stash", "pop", "--quiet"]);
  return pop.ok ? { ok: true } : { ok: false, error: (pop.err || pop.out || "").split(/\r?\n/)[0] };
}

function readHarnessVersion(root) {
  try {
    const doc = JSON.parse(fs.readFileSync(path.join(root, ".harness.json"), "utf8"));
    return doc && doc.version ? String(doc.version) : null;
  } catch (_) {
    return null;
  }
}

function docsArePlaceholders(worktree, job, opts = {}) {
  const id = String(opts.feature || job?.feature || "").toUpperCase();
  const slug = String(opts.slug || job?.slug || id.toLowerCase());
  if (!id) return false;
  const skeletonFiles = artifactVerify.skeletonFilesFor({
    id,
    slug,
    risk: job?.risk || opts.risk || "low",
    kind: job?.kind || opts.kind || "feature",
  });
  for (const rel of Object.keys(skeletonFiles || {})) {
    const abs = path.join(worktree, rel);
    if (!fs.existsSync(abs)) continue;
    const src = fs.readFileSync(abs, "utf8");
    if (artifactVerify.matchesSkeleton(src, skeletonFiles[rel])) return true;
  }
  const intent = path.join(worktree, ".agents", "features", slug, "intent.md");
  if (fs.existsSync(intent)) {
    const src = fs.readFileSync(intent, "utf8");
    const failures = artifactVerify.validateIntent(src, { path: `.agents/features/${slug}/intent.md`, skeletonFiles });
    if (failures.length) return true;
  }
  return false;
}

function workerEnv(job, opts = {}) {
  return {
    AGENT_HARNESS_ORCHESTRATOR_WORKER: "1",
    AGENT_HARNESS_FEATURE: String(job?.feature || ""),
    AGENT_HARNESS_JOB_ID: String(job?.id || ""),
    AGENT_HARNESS_WORKTREE: String(opts.worktree || job?.worktree || ""),
    AGENT_HARNESS_UNATTENDED: opts.unattended ? "1" : "0",
  };
}

function parseAheadBehind(out) {
  const parts = String(out || "").trim().split(/\s+/).map((n) => Number(n));
  if (parts.length < 2 || !Number.isFinite(parts[0]) || !Number.isFinite(parts[1])) return { ahead: 0, behind: 0 };
  return { ahead: parts[0], behind: parts[1] };
}

function preflight(root, job, opts = {}) {
  const worktree = path.resolve(opts.worktree || (job && job.worktree) || root);
  const failures = [];
  const repairs = [];
  const addFailure = (code, message, detail) => failures.push({ code, message, ...(detail || {}) });
  const expectedBranch = opts.branch || (job && job.branch) || null;
  const now = typeof opts.now === "number" ? opts.now : Date.now();
  const result = {
    ok: false,
    checkedAt: new Date(now).toISOString(),
    worktree,
    cwdMatchesFeature: opts.cwd ? sameDir(opts.cwd, worktree) : true,
    branch: null,
    expectedBranch,
    headSha: null,
    mainSha: null,
    ahead: 0,
    behind: 0,
    clean: false,
    docsArePlaceholders: false,
    harnessFresh: true,
    leaseHolder: null,
    preRepairSha: null,
    postRepairSha: null,
    baseSha: (job && job.baseSha) || null,
    repairs,
    failures,
  };

  if (!fs.existsSync(worktree)) {
    addFailure("missing_worktree", `worktree does not exist: ${worktree}`);
    return result;
  }
  const top = git(worktree, ["rev-parse", "--show-toplevel"]);
  if (!top.ok || !sameDir(top.out, worktree)) {
    addFailure("worktree_mismatch", `git top-level is ${top.out || "unknown"}, expected ${worktree}`);
  }
  if (!result.cwdMatchesFeature) {
    addFailure("cwd_mismatch", `cwd does not match the feature worktree ${worktree}`);
  }
  const branch = git(worktree, ["rev-parse", "--abbrev-ref", "HEAD"]);
  result.branch = branch.ok ? branch.out : null;
  if (expectedBranch && result.branch !== expectedBranch) {
    addFailure("branch_mismatch", `branch is ${result.branch || "unknown"}, expected ${expectedBranch}`);
  }
  const head = git(worktree, ["rev-parse", "HEAD"]);
  result.headSha = head.ok ? head.out : null;
  result.preRepairSha = result.headSha;
  result.postRepairSha = result.headSha;

  const leaseCheck = opts.skipLease ? { held: false, holder: null } : checkWorktreeLeases(root, job, worktree, opts);
  if (leaseCheck.held) {
    result.leaseHolder = leaseCheck.holder;
    addFailure("lease_held", `worktree lease held by ${leaseCheck.holder}`, { holder: leaseCheck.holder });
  }

  let dirty = dirtyPaths(worktree, job, opts);
  if (dirty === null) {
    addFailure("not_git", `not a git worktree: ${worktree}`);
  } else {
    result.clean = dirty.length === 0;
  }
  if (dirty && dirty.length) {
    addFailure("worktree_dirty", `working tree is not clean (${dirty.join(", ")})`);
  }

  const mainRef = opts.mainRef || "origin/main";
  let fetchOk = true;
  if (!opts.skipSync && !opts.skipFetch) {
    let f = git(worktree, ["fetch", "origin", "main"], { timeout: 30000 });
    if (!f.ok) f = git(worktree, ["fetch", "origin", "main"], { timeout: 30000 });
    fetchOk = f.ok;
  }
  const hasMain = git(worktree, ["rev-parse", "--verify", mainRef]).ok;
  if (hasMain) {
    const mainSha = git(worktree, ["rev-parse", mainRef]);
    result.mainSha = mainSha.ok ? mainSha.out : null;
    const counts = git(worktree, ["rev-list", "--left-right", "--count", `HEAD...${mainRef}`]);
    if (counts.ok) {
      const ab = parseAheadBehind(counts.out);
      result.ahead = ab.ahead;
      result.behind = ab.behind;
    }
    if (!opts.skipSync && fetchOk && result.behind > 0) {
      if (dirty && dirty.length) {
        addFailure("dirty_sync_required", "cannot sync with origin/main while the worktree has tracked/untracked changes");
      } else {
        const pending = statusPaths(worktree) || [];
        const stash = pending.length ? stashLocalChanges(worktree) : { ok: true, created: false };
        if (!stash.ok) {
          addFailure("stash_failed", `could not stash local changes before syncing with ${mainRef}: ${stash.error || "unknown"}`);
        } else {
          if (stash.created) repairs.push({ action: "stash_local_changes", ok: true });
          try {
            if (result.ahead === 0) {
              const m = git(worktree, ["merge", "--ff-only", mainRef], { timeout: 30000 });
              const repair = { action: "merge_ff_only", ok: m.ok };
              repairs.push(repair);
              if (!m.ok) addFailure("sync_failed", `merge --ff-only ${mainRef} failed: ${(m.err || m.out || "").split(/\r?\n/)[0]}`);
            } else {
              const r = git(worktree, ["rebase", mainRef], { timeout: 30000 });
              const repair = { action: "rebase_onto_main", ok: r.ok };
              repairs.push(repair);
              if (!r.ok) {
                const conflicts = git(worktree, ["diff", "--name-only", "--diff-filter=U"]);
                const conflictPaths = conflicts.ok ? conflicts.out.split(/\r?\n/).filter(Boolean) : [];
                const detail = (r.err || r.out || "").split(/\r?\n/).find((line) => line.trim()) || "unknown";
                git(worktree, ["rebase", "--abort"]);
                if (conflictPaths.length) {
                  addFailure("rebase_conflict", `rebase onto ${mainRef} conflicted: ${conflictPaths.join(", ")}`, {
                    conflicts: conflictPaths,
                  });
                } else {
                  addFailure("rebase_failed", `rebase onto ${mainRef} failed: ${detail}`, { conflicts: [] });
                }
              }
            }
          } finally {
            if (stash.created) {
              const restored = restoreLocalChanges(worktree);
              repairs.push({ action: "restore_local_changes", ok: restored.ok });
              if (!restored.ok) {
                addFailure("stash_restore_failed", `could not restore stashed local changes: ${restored.error || "unknown"}`);
              }
            }
          }
        }
      }
    }
  } else if (!opts.skipSync && opts.requireRemote) {
    addFailure("missing_main_ref", `cannot resolve ${mainRef}`);
  }
  const afterHead = git(worktree, ["rev-parse", "HEAD"]);
  if (afterHead.ok) {
    result.postRepairSha = afterHead.out;
    if (result.behind > 0 || repairs.some((r) => r.ok)) result.headSha = afterHead.out;
  }
  if (result.mainSha) result.baseSha = result.mainSha;
  else if (afterHead.ok) result.baseSha = afterHead.out;

  const mainVersion = readHarnessVersion(root);
  const wtVersion = readHarnessVersion(worktree);
  if (mainVersion && wtVersion && mainVersion !== wtVersion) {
    result.harnessFresh = false;
    addFailure("harness_stale", `worktree harness ${wtVersion} is stale vs main ${mainVersion}`);
  } else if (mainVersion && !wtVersion && !sameDir(root, worktree)) {
    result.harnessFresh = false;
    addFailure("harness_stale", `worktree is missing .harness.json (main is ${mainVersion})`);
  }
  result.docsArePlaceholders = docsArePlaceholders(worktree, job, opts);
  result.ok = failures.length === 0;
  result.code = failures.length ? failures[0].code : "ok";
  result.reason = failures.length ? failures[0].message : null;
  return result;
}

module.exports = {
  WORKER_LEASE_TTL_MS,
  WORKER_HEARTBEAT_MS,
  leaseDir,
  leasePath,
  readWorkerLeases,
  readWorkerLease,
  acquireWorkerLease,
  heartbeatWorkerLease,
  releaseWorkerLease,
  workerLeaseLive,
  checkWorktreeLeases,
  dirtyPaths,
  docsArePlaceholders,
  workerEnv,
  preflight,
};
