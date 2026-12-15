"use strict";
/*
 * orchestrator-store — the durable, crash-safe journal behind the parallel
 * feature orchestrator (F-068).
 *
 * The journal is the source of truth, not a model's memory:
 *   .serve/orchestrator/state.json   — jobs, pause flag, AIMD state
 *   .serve/orchestrator/events.jsonl — append-only transition/timing log
 *   .serve/orchestrator/land.lock/   — single-lander lease (dir is atomic)
 *
 * Writes are atomic (tmp + rename); the event log is append-only. The lander
 * lock reuses the same birth-token lease semantics as `.serve/sessions/*` so a
 * recycled pid can never count as a live lander.
 */

const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");
const crypto = require("crypto");
const lease = require("./lease-lib");
const lib = require("./orchestrator-lib");
const { z } = require("./vendor/zod.cjs");

const STATE_VERSION = 2;
const LAND_LOCK_TTL_MS = 15 * 60 * 1000;
const EVENT_LOG_MAX_BYTES = 2 * 1024 * 1024;
const EVENT_LOG_FILES = 5;
const ATTEMPT_RETENTION = 20;
const WORKER_LEASE_GRACE_MS = 30 * 1000;

const JobRecordSchema = z
  .object({
    id: z.string().optional(),
    feature: z.string().optional(),
    phase: z.string().optional(),
    state: z.string().optional(),
    step: z.number().optional(),
    attempts: z.union([z.number(), z.array(z.any())]).optional(),
    risk: z.string().nullable().optional(),
    tier: z.string().nullable().optional(),
    kind: z.string().nullable().optional(),
    slug: z.string().nullable().optional(),
    branch: z.string().nullable().optional(),
    worktree: z.string().nullable().optional(),
    baseSha: z.string().nullable().optional(),
    owned: z.array(z.string()).optional(),
    steps: z.array(z.string()).nullable().optional(),
    priority: z.string().nullable().optional(),
    worker: z.string().nullable().optional(),
    designMode: z.string().nullable().optional(),
    code: z.string().nullable().optional(),
    reason: z.string().nullable().optional(),
    outcome: z.string().nullable().optional(),
    brief: z.any().optional(),
    createdAt: z.number().optional(),
    updatedAt: z.number().optional(),
  })
  .loose();

const StateSchema = z
  .object({
    version: z.number().optional(),
    seq: z.number().optional(),
    updatedAt: z.number().optional(),
    paused: z.union([z.boolean(), z.object({ reason: z.string().optional() }).loose(), z.null()]).optional(),
    aimd: z.any().optional(),
    approvals: z.record(z.string(), z.any()).optional(),
    jobs: z.record(z.string(), JobRecordSchema).optional(),
  })
  .loose();

function orchestratorDir(root) {
  return path.join(root, ".serve", "orchestrator");
}
function statePath(root) {
  return path.join(orchestratorDir(root), "state.json");
}
function eventsPath(root) {
  return path.join(orchestratorDir(root), "events.jsonl");
}
function landLockDir(root) {
  return path.join(orchestratorDir(root), "land.lock");
}
function landLockHolderPath(root) {
  return path.join(landLockDir(root), "holder.json");
}

function git(root, args, opts = {}) {
  const r = spawnSync("git", args, {
    cwd: opts.cwd || root,
    encoding: "utf8",
    timeout: opts.timeout || 15000,
  });
  return {
    ok: r.status === 0,
    status: r.status,
    out: (r.stdout || "").trim(),
    err: (r.stderr || "").trim(),
  };
}

/* The queue is shared by every feature worktree, so the journal lives in the
 * repository's MAIN checkout, not in whichever linked worktree asked. */
function controlRoot(root) {
  const r = git(root, ["worktree", "list", "--porcelain"]);
  if (r.ok && r.out) {
    const first = r.out.split(/\r?\n/).find((line) => line.startsWith("worktree "));
    if (first) {
      const dir = first.slice("worktree ".length).trim();
      if (dir) return dir;
    }
  }
  return root;
}

function emptyState() {
  return { version: STATE_VERSION, seq: 0, updatedAt: 0, paused: null, aimd: null, approvals: {}, jobs: {} };
}

function backupCorruptState(root, raw) {
  try {
    const dir = orchestratorDir(root);
    let stamp = Date.now();
    let dest = path.join(dir, `.state.corrupt.${stamp}.json`);
    // Two corrupt reads in the same millisecond must not overwrite each other's
    // backup; bump the numeric suffix until the filename is free.
    while (fs.existsSync(dest)) {
      stamp += 1;
      dest = path.join(dir, `.state.corrupt.${stamp}.json`);
    }
    if (raw != null) fs.writeFileSync(dest, raw, "utf8");
    else if (fs.existsSync(statePath(root))) fs.copyFileSync(statePath(root), dest);
    return dest;
  } catch (_) {
    return null;
  }
}

function readState(root) {
  const file = statePath(root);
  let raw;
  try {
    raw = fs.readFileSync(file, "utf8");
  } catch (_) {
    return emptyState();
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    console.error(`orchestrator-store: corrupt state.json (${err.message}); backing up and starting empty`);
    backupCorruptState(root, raw);
    return emptyState();
  }
  const validated = StateSchema.safeParse(parsed);
  if (!validated.success || !parsed || typeof parsed !== "object" || !parsed.jobs) {
    console.error("orchestrator-store: invalid state.json schema; backing up and starting empty");
    backupCorruptState(root, raw);
    return emptyState();
  }
  if (Number(parsed.version || STATE_VERSION) > STATE_VERSION) {
    console.error(`orchestrator-store: state.json version ${parsed.version} is newer than supported ${STATE_VERSION}; backing up`);
    backupCorruptState(root, raw);
    return emptyState();
  }
  return {
    version: parsed.version || STATE_VERSION,
    seq: Number(parsed.seq) || 0,
    updatedAt: Number(parsed.updatedAt) || 0,
    paused: parsed.paused || null,
    aimd: parsed.aimd || null,
    approvals: parsed.approvals && typeof parsed.approvals === "object" ? parsed.approvals : {},
    jobs: parsed.jobs && typeof parsed.jobs === "object" ? parsed.jobs : {},
  };
}

function writeState(root, state) {
  const dir = orchestratorDir(root);
  fs.mkdirSync(dir, { recursive: true });
  const next = { ...state, version: STATE_VERSION, updatedAt: Date.now() };
  const tmp = path.join(dir, `.state.${process.pid}.tmp`);
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2) + "\n", "utf8");
  fs.renameSync(tmp, statePath(root));
  return next;
}

function appendEvent(root, event) {
  const dir = orchestratorDir(root);
  fs.mkdirSync(dir, { recursive: true });
  const file = eventsPath(root);
  try {
    const st = fs.statSync(file);
    if (st.size > EVENT_LOG_MAX_BYTES) {
      // Non-destructive rotation: events.jsonl + .1 .. .4 (5 files × 2 MB).
      const archives = EVENT_LOG_FILES - 1;
      for (let i = archives - 1; i >= 1; i--) {
        const from = `${file}.${i}`;
        const to = `${file}.${i + 1}`;
        if (fs.existsSync(from)) {
          try {
            fs.rmSync(to, { force: true });
          } catch (_) {
            /* best-effort */
          }
          fs.renameSync(from, to);
        }
      }
      fs.renameSync(file, file + ".1");
    }
  } catch {
    /* absent — nothing to rotate */
  }
  const rec = { ts: Date.now(), ...event };
  fs.appendFileSync(file, JSON.stringify(rec) + "\n", "utf8");
  return rec;
}

function readEvents(root, limit) {
  try {
    const lines = fs.readFileSync(eventsPath(root), "utf8").split(/\r?\n/).filter(Boolean);
    const tail = typeof limit === "number" && limit > 0 ? lines.slice(-limit) : lines;
    return tail.map((line) => {
      try {
        return JSON.parse(line);
      } catch {
        return { raw: line };
      }
    });
  } catch {
    return [];
  }
}

function bump(state) {
  state.seq = (Number(state.seq) || 0) + 1;
  return state.seq;
}

/* Create (or return) the job for a (feature, phase). Idempotent: an existing
 * job that is not failed/quarantined is returned untouched, so a retried
 * `enqueue` never forks a second job or loses history. */
function createJob(root, input, opts = {}) {
  const phase = input.phase || "implement";
  const id = input.id || lib.jobId(input.feature, phase);
  const state = readState(root);
  const existing = state.jobs[id];
  if (existing && !["failed", "quarantined"].includes(existing.state)) {
    return { job: existing, created: false };
  }
  const now = typeof opts.now === "number" ? opts.now : Date.now();
  const job = {
    id,
    feature: String(input.feature || "").toUpperCase(),
    phase,
    state: input.state || "queued",
    priority: input.priority || "P3",
    resourceClass: input.resourceClass || lib.resourceOf({ phase }),
    branch: input.branch || null,
    worktree: input.worktree || null,
    baseSha: input.baseSha || null,
    owned: Array.isArray(input.owned) ? input.owned : [],
    contracts: Array.isArray(input.contracts) ? input.contracts : [],
    dependsOn: Array.isArray(input.dependsOn) ? input.dependsOn : [],
    attempts: Number(input.attempts) || 0,
    retryBudget: Number(input.retryBudget) || undefined,
    worker: input.worker || (phase === "prep" ? "scout" : phase === "design" ? "design" : "builder"),
    readOnly: input.readOnly === true,
    writes: input.writes || null,
    artifacts: Array.isArray(input.artifacts) ? input.artifacts : [],
    steps: Array.isArray(input.steps) ? input.steps : null,
    step: Number(input.step) || 0,
    risk: input.risk || null,
    slug: input.slug || null,
    kind: input.kind || null,
    tier: input.tier || null,
    brief: input.brief || null,
    designMode: input.designMode || null,
    answers: Array.isArray(input.answers) ? input.answers : [],
    autonomy: input.autonomy || null,
    repairs: input.repairs || {},
    outcome: input.outcome || null,
    code: input.code || null,
    blocker: input.blocker || null,
    operator_attention: Boolean(input.operator_attention),
    awaiting_land_approval: Boolean(input.awaiting_land_approval),
    nextAttemptAt: input.nextAttemptAt || null,
    lease: input.lease || null,
    gate: input.gate || null,
    landedSha: input.landedSha || null,
    deploy: input.deploy || null,
    enqueuedAt: now,
    readyAt: now,
    updatedAt: now,
    reason: input.reason || null,
    history: [],
  };
  state.jobs[id] = job;
  bump(state);
  writeState(root, state);
  appendEvent(root, { type: "enqueue", id, feature: job.feature, phase, state: job.state });
  return { job, created: true };
}

/* Move a job through a legal transition. Returns { ok, job?, code, reason }. */
function transitionJob(root, id, to, meta = {}, opts = {}) {
  const state = readState(root);
  const job = state.jobs[id];
  if (!job) return { ok: false, code: "not_found", reason: `no job ${id}` };
  const check = lib.checkTransition(job.state, to);
  if (!check.ok) return { ok: false, job, code: "illegal_transition", reason: check.reason };
  const now = typeof opts.now === "number" ? opts.now : Date.now();
  const from = job.state;
  job.state = to;
  job.updatedAt = now;
  Object.assign(job, meta, { state: to, updatedAt: now });
  job.history = (job.history || []).slice(-19);
  job.history.push({ from, to, ts: now, reason: meta.reason || null });
  bump(state);
  writeState(root, state);
  appendEvent(root, {
    type: "transition",
    id,
    feature: job.feature,
    phase: job.phase,
    from,
    to,
    code: meta.code || null,
    reason: meta.reason || null,
  });
  return { ok: true, job, from, code: "ok" };
}

/* Patch a live job without changing its state (the design step pointer, a gate
 * result, the landed SHA). The caller owns legality; this is a bounded write. */
function updateJob(root, id, meta = {}, opts = {}) {
  const state = readState(root);
  const job = state.jobs[id];
  if (!job) return { ok: false, code: "not_found", reason: `no job ${id}` };
  Object.assign(job, meta, { id, updatedAt: typeof opts.now === "number" ? opts.now : Date.now() });
  bump(state);
  writeState(root, state);
  appendEvent(root, { type: "update", id, feature: job.feature, phase: job.phase, patch: Object.keys(meta) });
  return { ok: true, job };
}

/* Record an explicit human approval (high-risk plan). It is journal state, not
 * a handoff convention, so `advance` can enforce it deterministically. */
function recordApproval(root, feature, kind = "plan", by = "operator", opts = {}) {
  const state = readState(root);
  const key = `${String(feature || "").toUpperCase()}:${kind}`;
  state.approvals[key] = {
    feature: String(feature || "").toUpperCase(),
    kind,
    by: by || "operator",
    at: typeof opts.now === "number" ? opts.now : Date.now(),
  };
  bump(state);
  writeState(root, state);
  appendEvent(root, { type: "approval", feature: state.approvals[key].feature, kind, by: state.approvals[key].by });
  return state.approvals[key];
}

function readApproval(root, feature, kind = "plan") {
  const state = readState(root);
  return state.approvals[`${String(feature || "").toUpperCase()}:${kind}`] || null;
}

function setPause(root, reason, detail, opts = {}) {
  const state = readState(root);
  const now = typeof opts.now === "number" ? opts.now : Date.now();
  state.paused = reason ? { reason, detail: detail || null, at: now } : null;
  bump(state);
  writeState(root, state);
  appendEvent(root, { type: reason ? "pause" : "resume", reason: reason || null, detail: detail || null });
  return state.paused;
}

function setAimd(root, next) {
  const state = readState(root);
  state.aimd = next;
  bump(state);
  writeState(root, state);
  return state.aimd;
}

/* --------------------------------------------------------------- land lock */

function readLandLock(root) {
  try {
    return JSON.parse(fs.readFileSync(landLockHolderPath(root), "utf8"));
  } catch {
    return null;
  }
}

function landLockStatus(rec, opts = {}) {
  if (!rec) return { live: false, reason: "absent" };
  return lease.leaseStatus(rec, {
    now: opts.now,
    maxAgeMs: opts.ttlMs || LAND_LOCK_TTL_MS,
  });
}

/* Acquire the single-lander lease. `mkdir` is the atomic primitive; a stale
 * holder (dead/recycled pid or an expired heartbeat) is reclaimed once. */
function acquireLandLock(root, meta = {}, opts = {}) {
  const dir = landLockDir(root);
  fs.mkdirSync(path.dirname(dir), { recursive: true });
  const now = typeof opts.now === "number" ? opts.now : Date.now();
  const ttlMs = opts.ttlMs || LAND_LOCK_TTL_MS;
  const token = lease.birthToken(process.pid);
  const holder = {
    holder: meta.holder || `pid-${process.pid}`,
    feature: meta.feature || null,
    pid: process.pid,
    bootId: token.bootId,
    procStart: token.procStart,
    startedAt: now,
    heartbeatAt: now,
    ttlMs,
  };
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      fs.mkdirSync(dir);
      fs.writeFileSync(landLockHolderPath(root), JSON.stringify(holder), "utf8");
      appendEvent(root, { type: "land_lock", id: "acquire", feature: holder.feature, holder: holder.holder });
      return { acquired: true, holder };
    } catch (err) {
      if (err.code !== "EEXIST") throw err;
      const current = readLandLock(root);
      const status = landLockStatus(current, { now, ttlMs });
      if (status.live) {
        return {
          acquired: false,
          code: "lander_held",
          reason: `land lock held by ${current.holder || "unknown"} (${status.reason})`,
          holder: current,
        };
      }
      // Reclaim exactly once. If another process wins the race, the next mkdir
      // reports EEXIST and the holder is live, which is the correct answer.
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {
        /* vanished — retry */
      }
    }
  }
  return { acquired: false, code: "lander_held", reason: "could not acquire the land lock", holder: readLandLock(root) };
}

function heartbeatLandLock(root, holderId, opts = {}) {
  const rec = readLandLock(root);
  if (!rec || rec.holder !== holderId) return { ok: false, code: "not_holder" };
  rec.heartbeatAt = typeof opts.now === "number" ? opts.now : Date.now();
  fs.writeFileSync(landLockHolderPath(root), JSON.stringify(rec), "utf8");
  return { ok: true, holder: rec };
}

function releaseLandLock(root, holderId) {
  const rec = readLandLock(root);
  if (rec && holderId && rec.holder !== holderId) {
    return { ok: false, code: "not_holder", reason: `held by ${rec.holder}` };
  }
  fs.rmSync(landLockDir(root), { recursive: true, force: true });
  appendEvent(root, { type: "land_lock", id: "release", holder: holderId || (rec && rec.holder) || null });
  return { ok: true };
}

/* --------------------------------------------------------------- attempts */

function attemptsDir(root, feature) {
  return path.join(orchestratorDir(root), "attempts", String(feature || "unknown").toUpperCase());
}

function safeFileStem(value) {
  return String(value || "attempt").replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 120) || "attempt";
}

/* Write one bounded per-attempt trace outside state.json (retention: last 20
 * per feature). Prompts are hashed, never duplicated in full. */
function writeAttempt(root, job, attempt = {}, opts = {}) {
  const feature = String((job && job.feature) || attempt.feature || "UNKNOWN").toUpperCase();
  const dir = attemptsDir(root, feature);
  fs.mkdirSync(dir, { recursive: true });
  const attemptId = String(attempt.id || opts.attemptId || `attempt-${Date.now()}`);
  const record = { ...attempt };
  const promptText = record.prompt || opts.prompt || "";
  delete record.prompt;
  const rec = {
    schema: "orchestrator-attempt/1",
    jobId: job && job.id ? job.id : attempt.jobId || null,
    feature,
    phase: (job && job.phase) || attempt.phase || null,
    step: job && job.step != null ? job.step : attempt.step != null ? attempt.step : null,
    attemptId,
    at: typeof opts.now === "number" ? opts.now : Date.now(),
    prompt_hash: promptText ? crypto.createHash("sha256").update(String(promptText)).digest("hex") : null,
    ...record,
  };
  const file = path.join(dir, `${safeFileStem(attemptId)}.json`);
  fs.writeFileSync(file, JSON.stringify(rec, null, 2) + "\n", "utf8");
  try {
    const files = fs
      .readdirSync(dir)
      .filter((n) => n.endsWith(".json"))
      .map((n) => ({ name: n, mtime: fs.statSync(path.join(dir, n)).mtimeMs }))
      .sort((a, b) => a.mtime - b.mtime || a.name.localeCompare(b.name));
    for (const old of files.slice(0, Math.max(0, files.length - ATTEMPT_RETENTION))) {
      fs.rmSync(path.join(dir, old.name), { force: true });
    }
  } catch (_) {
    /* retention is best-effort */
  }
  return { path: file, record: rec };
}

function readAttempts(root, feature, opts = {}) {
  const dir = attemptsDir(root, feature);
  if (!fs.existsSync(dir)) return [];
  let files = fs
    .readdirSync(dir)
    .filter((n) => n.endsWith(".json"))
    .sort();
  if (typeof opts.limit === "number" && opts.limit > 0) files = files.slice(-opts.limit);
  return files
    .map((name) => {
      try {
        return JSON.parse(fs.readFileSync(path.join(dir, name), "utf8"));
      } catch (_) {
        return null;
      }
    })
    .filter(Boolean);
}

/* --------------------------------------------------------------- worker leases */

function workerLeaseDir(root) {
  return path.join(orchestratorDir(root), "leases");
}

function workerLeasePath(root, jobOrId) {
  const id = typeof jobOrId === "string" ? jobOrId : jobOrId && (jobOrId.id || jobOrId.feature);
  return path.join(workerLeaseDir(root), `${String(id || "unknown")}.json`);
}

function readWorkerLease(root, job) {
  const candidates = [];
  if (typeof job === "string") candidates.push(job);
  else if (job) candidates.push(job.id, job.feature);
  for (const candidate of candidates) {
    if (!candidate) continue;
    try {
      return JSON.parse(fs.readFileSync(workerLeasePath(root, candidate), "utf8"));
    } catch (_) {
      /* try next */
    }
  }
  return null;
}

function workerLeaseLive(rec, opts = {}) {
  if (!rec) return false;
  const ttl = rec.ttlMs || opts.ttlMs || 2 * 60 * 1000;
  return lease.leaseStatus(rec, { now: opts.now, maxAgeMs: ttl }).live;
}

function removeWorkerLeaseFiles(root, job) {
  const ids = new Set([job && job.id, job && job.feature].filter(Boolean));
  for (const id of ids) {
    try {
      fs.rmSync(workerLeasePath(root, id), { force: true });
    } catch (_) {
      /* best-effort */
    }
  }
}

function abortHalfRebase(worktree) {
  if (!worktree || !fs.existsSync(worktree)) return;
  const hasRebase = fs.existsSync(path.join(worktree, ".git", "rebase-merge")) ||
    fs.existsSync(path.join(worktree, ".git", "rebase-apply"));
  if (hasRebase) git(worktree, ["rebase", "--abort"]);
}

/* --------------------------------------------------------------- reconcile */

function remoteHead(root, remote = "origin", branch = "main") {
  const r = git(root, ["ls-remote", remote, `refs/heads/${branch}`]);
  if (!r.ok || !r.out) return null;
  return r.out.split(/\s+/)[0] || null;
}

function localHead(root) {
  const r = git(root, ["rev-parse", "HEAD"]);
  return r.ok ? r.out : null;
}

function branchHead(root, branch) {
  if (!branch) return null;
  const r = git(root, ["rev-parse", "--verify", branch]);
  return r.ok ? r.out : null;
}

function isAncestor(root, commit, of) {
  if (!commit || !of) return false;
  return git(root, ["merge-base", "--is-ancestor", commit, of]).ok;
}

/*
 * Classify a job that was landing when the process died, against remote truth
 * (never against a model's claim):
 *   landed       — the branch (or a commit containing it) is on origin/main
 *   unknown_push — remote moved away from the job's base but we cannot prove
 *                  the branch landed; a human must decide before replay
 *   retry        — the branch is not on origin/main; the idempotent lander may
 *                  run again
 *   untouched    — the job is not in a landing state
 */
function reconcileJob(root, job, opts = {}) {
  if (!job || !["landing", "landed"].includes(job.state)) {
    return { state: "untouched", reason: `job is ${job && job.state}` };
  }
  const remote = opts.remote || "origin";
  const branch = opts.branch || "main";
  const remoteSha = opts.remoteSha || remoteHead(root, remote, branch);
  const wt = job.worktree && fs.existsSync(job.worktree) ? job.worktree : root;
  const head = opts.branchSha || branchHead(wt, job.branch) || null;
  if (!remoteSha) return { state: "retry", code: "no_remote", remoteSha, branchSha: head };
  if (job.state === "landed") return { state: "landed", remoteSha, branchSha: head };
  if (head && (head === remoteSha || isAncestor(root, head, remoteSha))) {
    return { state: "landed", remoteSha, branchSha: head };
  }
  if (job.baseSha && remoteSha !== job.baseSha && !isAncestor(root, job.baseSha, remoteSha)) {
    return {
      state: "unknown_push",
      code: "remote_moved",
      remoteSha,
      branchSha: head,
      baseSha: job.baseSha,
      reason: "origin/main moved and the branch is not contained — inspect before retrying",
    };
  }
  return { state: "retry", code: "not_on_main", remoteSha, branchSha: head };
}

function reconcileJournal(root, opts = {}) {
  const state = readState(root);
  const out = [];
  const now = typeof opts.now === "number" ? opts.now : Date.now();
  const graceMs = typeof opts.graceMs === "number" ? opts.graceMs : WORKER_LEASE_GRACE_MS;
  for (const job of Object.values(state.jobs)) {
    if (job && ["running", "admitted"].includes(job.state)) {
      const rec = readWorkerLease(root, job);
      const live = rec ? workerLeaseLive(rec, { now }) : false;
      const lastActivity = Math.max(
        Number(job.updatedAt) || 0,
        Number(job.startedAt) || 0,
        Number(job.enqueuedAt) || 0
      );
      const absentStale = !rec && (now - lastActivity >= graceMs || opts.requireGrace === false);
      if ((rec && !live) || absentStale) {
        abortHalfRebase(job.worktree);
        const moved = transitionJob(
          root,
          job.id,
          "retry_wait",
          {
            code: "worker_crashed",
            reason: "orphaned worker lease reclaimed",
            crashedAt: now,
            step: job.step,
          },
          { now }
        );
        removeWorkerLeaseFiles(root, job);
        if (moved.ok) {
          appendEvent(root, {
            type: "reconcile_crash",
            id: job.id,
            feature: job.feature,
            phase: job.phase,
            code: "worker_crashed",
            lease: rec ? (live ? "live" : "dead") : "absent",
          });
          out.push({ id: job.id, state: "retry_wait", code: "worker_crashed", reason: "orphaned worker lease reclaimed" });
        } else {
          out.push({ id: job.id, state: job.state, code: moved.code, reason: moved.reason });
        }
        continue;
      }
    }
    const verdict = reconcileJob(root, job, opts);
    if (verdict.state === "landed" && job.state === "landing") {
      transitionJob(root, job.id, "landed", {
        code: "reconciled",
        reason: "remote truth shows the branch on main",
      });
    }
    if (verdict.state !== "untouched") out.push({ id: job.id, ...verdict });
  }
  return out;
}

module.exports = {
  STATE_VERSION,
  StateSchema,
  JobRecordSchema,
  EVENT_LOG_FILES,
  ATTEMPT_RETENTION,
  WORKER_LEASE_GRACE_MS,
  updateJob,
  recordApproval,
  readApproval,
  LAND_LOCK_TTL_MS,
  attemptsDir,
  writeAttempt,
  readAttempts,
  workerLeaseDir,
  workerLeasePath,
  readWorkerLease,
  workerLeaseLive,
  orchestratorDir,
  statePath,
  eventsPath,
  landLockDir,
  controlRoot,
  readState,
  writeState,
  appendEvent,
  readEvents,
  createJob,
  transitionJob,
  setPause,
  setAimd,
  readLandLock,
  landLockStatus,
  acquireLandLock,
  heartbeatLandLock,
  releaseLandLock,
  remoteHead,
  localHead,
  branchHead,
  isAncestor,
  reconcileJob,
  reconcileJournal,
};
