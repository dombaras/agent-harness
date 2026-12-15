"use strict";
/* F-181 Phase 0/2 — preflight workspace validation, safe origin/main sync,
 * conflict abort, birth-token lease refusal, child env and worker-passive
 * global freshness hook. */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const ROOT = path.resolve(__dirname, "..");
const preflight = require("../templates/scripts/qa/orchestrator-preflight");
const lease = require("../templates/scripts/qa/lease-lib");

function tmp(prefix = "orch-preflight-") {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}
function git(cwd, args) {
  return spawnSync("git", args, { cwd, encoding: "utf8" });
}
function mustGit(cwd, args) {
  const r = git(cwd, args);
  if (r.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${r.stderr || r.stdout}`);
  return (r.stdout || "").trim();
}
function configure(dir) {
  mustGit(dir, ["config", "user.email", "test@example.com"]);
  mustGit(dir, ["config", "user.name", "test"]);
}
function setupRepo() {
  const root = tmp();
  const origin = path.join(tmp("orch-origin-"), "origin.git");
  mustGit(root, ["init", "-q", "-b", "main"]);
  configure(root);
  fs.writeFileSync(path.join(root, "README.md"), "base\n");
  mustGit(root, ["add", "."]);
  mustGit(root, ["commit", "-qm", "base"]);
  mustGit(path.dirname(origin), ["init", "-q", "--bare", origin]);
  // Keep the bare remote's default HEAD on main even on hosts whose git
  // default branch is master; otherwise the sibling clone checks out an unborn
  // master and `push origin main` has no local ref to push.
  mustGit(origin, ["symbolic-ref", "HEAD", "refs/heads/main"]);
  mustGit(root, ["remote", "add", "origin", origin]);
  mustGit(root, ["push", "-q", "-u", "origin", "main"]);
  // a sibling clone used to advance origin/main
  const other = path.join(tmp("orch-other-"), "other");
  mustGit(path.dirname(other), ["clone", "-q", origin, other]);
  configure(other);
  return { root, origin, other };
}
function advanceMain(other, file, content) {
  fs.writeFileSync(path.join(other, file), content);
  mustGit(other, ["add", "."]);
  mustGit(other, ["commit", "-qm", `advance ${file}`]);
  mustGit(other, ["push", "-q", "origin", "main"]);
  return mustGit(other, ["rev-parse", "HEAD"]);
}

test("preflight validates git top-level/branch/clean state and returns child env contract", () => {
  const { root } = setupRepo();
  mustGit(root, ["checkout", "-q", "-b", "f-1"]);
  const job = { id: "F-1:implement", feature: "F-1", phase: "implement", branch: "f-1", worktree: root, owned: ["src/a.js"] };
  const res = preflight.preflight(root, job, { skipSync: true });
  assert.equal(res.ok, true, JSON.stringify(res.failures));
  assert.equal(res.branch, "f-1");
  assert.equal(res.clean, true);
  assert.equal(res.cwdMatchesFeature, true);
  const env = preflight.workerEnv(job, { worktree: root, unattended: true });
  assert.equal(env.AGENT_HARNESS_ORCHESTRATOR_WORKER, "1");
  assert.equal(env.AGENT_HARNESS_FEATURE, "F-1");
  assert.equal(env.AGENT_HARNESS_JOB_ID, "F-1:implement");
  assert.equal(env.AGENT_HARNESS_WORKTREE, root);
  assert.equal(env.AGENT_HARNESS_UNATTENDED, "1");

  const wrongBranch = preflight.preflight(root, { ...job, branch: "other" }, { skipSync: true });
  assert.equal(wrongBranch.ok, false);
  assert.ok(wrongBranch.failures.some((f) => f.code === "branch_mismatch"));

  fs.writeFileSync(path.join(root, "stray.txt"), "dirty\n");
  const dirty = preflight.preflight(root, job, { skipSync: true });
  assert.equal(dirty.ok, false);
  assert.ok(dirty.failures.some((f) => f.code === "worktree_dirty"));
});

test("preflight fast-forwards a behind branch and re-derives baseSha", () => {
  const { root, other } = setupRepo();
  mustGit(root, ["checkout", "-q", "-b", "f-1"]);
  const newMain = advanceMain(other, "upstream.txt", "upstream\n");
  const job = { id: "F-1:implement", feature: "F-1", phase: "implement", branch: "f-1", worktree: root, owned: ["src/a.js"] };
  const res = preflight.preflight(root, job, {});
  assert.equal(res.ok, true, JSON.stringify(res.failures));
  assert.equal(res.ahead, 0);
  assert.equal(res.behind, 1);
  assert.ok(res.repairs.some((r) => r.action === "merge_ff_only" && r.ok));
  assert.equal(res.headSha, newMain);
  assert.equal(res.baseSha, newMain);
  assert.ok(fs.existsSync(path.join(root, "upstream.txt")));
});

test("preflight rebases a clean ahead branch onto origin/main", () => {
  const { root, other } = setupRepo();
  mustGit(root, ["checkout", "-q", "-b", "f-1"]);
  fs.mkdirSync(path.join(root, "src"), { recursive: true });
  fs.writeFileSync(path.join(root, "src", "a.js"), "own work\n");
  mustGit(root, ["add", "."]);
  mustGit(root, ["commit", "-qm", "own work"]);
  const newMain = advanceMain(other, "upstream.txt", "upstream\n");
  const job = { id: "F-1:implement", feature: "F-1", phase: "implement", branch: "f-1", worktree: root, owned: ["src/a.js"] };
  const res = preflight.preflight(root, job, {});
  assert.equal(res.ok, true, JSON.stringify(res.failures));
  assert.equal(res.ahead, 1);
  assert.equal(res.behind, 1);
  assert.ok(res.repairs.some((r) => r.action === "rebase_onto_main" && r.ok));
  assert.equal(res.baseSha, newMain);
  assert.equal(res.branch, "f-1");
  assert.ok(fs.existsSync(path.join(root, "src", "a.js")));
  assert.ok(fs.existsSync(path.join(root, "upstream.txt")));
});

test("preflight aborts a conflicting rebase and names the conflicting paths", () => {
  const { root, other } = setupRepo();
  mustGit(root, ["checkout", "-q", "-b", "f-1"]);
  fs.writeFileSync(path.join(root, "README.md"), "branch change\n");
  mustGit(root, ["add", "."]);
  mustGit(root, ["commit", "-qm", "branch edit"]);
  const branchHead = mustGit(root, ["rev-parse", "HEAD"]);
  advanceMain(other, "README.md", "main change\n");
  const job = { id: "F-1:implement", feature: "F-1", phase: "implement", branch: "f-1", worktree: root, owned: ["README.md"] };
  const res = preflight.preflight(root, job, {});
  assert.equal(res.ok, false);
  const conflict = res.failures.find((f) => f.code === "rebase_conflict");
  assert.ok(conflict, JSON.stringify(res.failures));
  assert.deepEqual(conflict.conflicts, ["README.md"]);
  assert.equal(mustGit(root, ["rev-parse", "HEAD"]), branchHead);
  assert.equal(mustGit(root, ["rev-parse", "--abbrev-ref", "HEAD"]), "f-1");
  assert.equal(git(root, ["status", "--porcelain"]).stdout.trim(), "");
});

test("preflight preserves ignored feature-doc edits while syncing an ahead branch", () => {
  const { root, other } = setupRepo();
  mustGit(root, ["checkout", "-q", "-b", "f-1"]);
  fs.mkdirSync(path.join(root, ".agents", "features", "f-1"), { recursive: true });
  fs.writeFileSync(path.join(root, ".agents", "features", "f-1", "intent.md"), "intent v1\n");
  mustGit(root, ["add", "."]);
  mustGit(root, ["commit", "-qm", "feature intent"]);
  const newMain = advanceMain(other, "upstream.txt", "upstream\n");
  fs.writeFileSync(path.join(root, ".agents", "features", "f-1", "intent.md"), "intent v2\n");
  const stashBefore = mustGit(root, ["stash", "list"]);
  const job = { id: "F-1:implement", feature: "F-1", phase: "implement", branch: "f-1", worktree: root, owned: [] };
  const res = preflight.preflight(root, job, {});
  assert.equal(res.ok, true, JSON.stringify(res.failures));
  assert.equal(res.clean, true);
  assert.equal(res.ahead, 1);
  assert.equal(res.behind, 1);
  assert.ok(res.repairs.some((r) => r.action === "rebase_onto_main" && r.ok));
  assert.ok(res.repairs.some((r) => r.action === "stash_local_changes" && r.ok));
  assert.ok(res.repairs.some((r) => r.action === "restore_local_changes" && r.ok));
  assert.equal(res.baseSha, newMain);
  assert.equal(fs.readFileSync(path.join(root, ".agents", "features", "f-1", "intent.md"), "utf8"), "intent v2\n");
  assert.ok(fs.existsSync(path.join(root, "upstream.txt")));
  assert.equal(mustGit(root, ["stash", "list"]), stashBefore);
  assert.match(mustGit(root, ["status", "--porcelain"]), /^M \.agents\/features\/f-1\/intent\.md$/m);
});

test("preflight restores ignored feature-doc edits after a conflicting rebase", () => {
  const { root, other } = setupRepo();
  mustGit(root, ["checkout", "-q", "-b", "f-1"]);
  fs.mkdirSync(path.join(root, ".agents", "features", "f-1"), { recursive: true });
  fs.writeFileSync(path.join(root, ".agents", "features", "f-1", "intent.md"), "intent v1\n");
  fs.writeFileSync(path.join(root, "README.md"), "branch change\n");
  mustGit(root, ["add", "."]);
  mustGit(root, ["commit", "-qm", "branch edit"]);
  advanceMain(other, "README.md", "main change\n");
  fs.writeFileSync(path.join(root, ".agents", "features", "f-1", "intent.md"), "intent v2\n");
  const stashBefore = mustGit(root, ["stash", "list"]);
  const job = { id: "F-1:implement", feature: "F-1", phase: "implement", branch: "f-1", worktree: root, owned: ["README.md"] };
  const res = preflight.preflight(root, job, {});
  assert.equal(res.ok, false);
  const conflict = res.failures.find((f) => f.code === "rebase_conflict");
  assert.ok(conflict, JSON.stringify(res.failures));
  assert.deepEqual(conflict.conflicts, ["README.md"]);
  assert.equal(fs.readFileSync(path.join(root, ".agents", "features", "f-1", "intent.md"), "utf8"), "intent v2\n");
  assert.equal(mustGit(root, ["stash", "list"]), stashBefore);
  assert.equal(git(root, ["diff", "--name-only", "--diff-filter=U"]).stdout.trim(), "");
  assert.match(mustGit(root, ["status", "--porcelain", "--untracked-files=all"]), /^M \.agents\/features\/f-1\/intent\.md$/m);
});

test("preflight does not mislabel a non-conflict rebase failure as rebase_conflict", () => {
  const { root, other } = setupRepo();
  mustGit(root, ["checkout", "-q", "-b", "f-1"]);
  fs.writeFileSync(path.join(root, "own.txt"), "own\n");
  mustGit(root, ["add", "."]);
  mustGit(root, ["commit", "-qm", "own work"]);
  advanceMain(other, "upstream.txt", "upstream\n");
  const lock = path.join(root, ".git", "index.lock");
  fs.writeFileSync(lock, "locked\n");
  try {
    const job = { id: "F-1:implement", feature: "F-1", phase: "implement", branch: "f-1", worktree: root, owned: [] };
    const res = preflight.preflight(root, job, {});
    assert.equal(res.ok, false);
    assert.ok(res.failures.some((f) => f.code === "rebase_failed"), JSON.stringify(res.failures));
    assert.ok(!res.failures.some((f) => f.code === "rebase_conflict"), JSON.stringify(res.failures));
  } finally {
    fs.rmSync(lock, { force: true });
  }
});

test("preflight refuses a live worktree lease held by another worker/session", () => {
  const { root } = setupRepo();
  mustGit(root, ["checkout", "-q", "-b", "f-1"]);
  const job = { id: "F-1:implement", feature: "F-1", phase: "implement", branch: "f-1", worktree: root };
  preflight.acquireWorkerLease(root, { id: "F-2:implement", feature: "F-2", worktree: root }, { worktree: root });
  const res = preflight.preflight(root, job, { skipSync: true });
  assert.equal(res.ok, false);
  assert.ok(res.failures.some((f) => f.code === "lease_held"));
  assert.match(res.leaseHolder, /F-2/);
  preflight.releaseWorkerLease(root, { id: "F-2:implement", feature: "F-2" });

  // dead lease is not a blocker and can be overwritten by acquire
  const dir = preflight.leaseDir(root);
  fs.writeFileSync(
    path.join(dir, "F-2:implement.json"),
    JSON.stringify({ jobId: "F-2:implement", pid: 999999, bootId: "x", worktree: root, heartbeatAt: 1, ttlMs: 1000 })
  );
  const ok = preflight.preflight(root, job, { skipSync: true });
  assert.equal(ok.ok, true, JSON.stringify(ok.failures));
  assert.equal(preflight.acquireWorkerLease(root, job, { worktree: root }).jobId, "F-1:implement");
  preflight.releaseWorkerLease(root, job);
});

test("global agy freshness hook is passive when AGENT_HARNESS_ORCHESTRATOR_WORKER=1", () => {
  const hook = require(path.join(ROOT, "contrib/agy-global/agent-harness-freshness/hooks/freshness.js"));
  const dir = tmp();
  mustGit(dir, ["init", "-q"]);
  const res = hook.evaluateTree(dir, { env: { AGENT_HARNESS_ORCHESTRATOR_WORKER: "1" } });
  assert.equal(res.action, "passive");
  assert.equal(res.output, undefined);
});

test("interactive session lease targeting a worktree blocks preflight", () => {
  const { root } = setupRepo();
  mustGit(root, ["checkout", "-q", "-b", "f-1"]);
  const sessionRoot = tmp("orch-sessions-");
  const sid = "ses_live";
  fs.mkdirSync(path.join(sessionRoot, ".serve", "sessions"), { recursive: true });
  const tok = lease.birthToken(process.pid);
  fs.writeFileSync(
    path.join(sessionRoot, ".serve", "sessions", `${sid}.json`),
    JSON.stringify({ sessionID: sid, pid: process.pid, bootId: tok.bootId, procStart: tok.procStart, startedAt: Date.now(), heartbeatAt: Date.now() })
  );
  fs.writeFileSync(path.join(sessionRoot, ".serve", "sessions", `${sid}.worktree`), root);
  const job = { id: "F-1:implement", feature: "F-1", phase: "implement", branch: "f-1", worktree: root };
  const res = preflight.preflight(sessionRoot, job, { skipSync: true });
  assert.equal(res.ok, false);
  assert.ok(res.failures.some((f) => f.code === "lease_held" && f.holder === sid));
});
