"use strict";
/* Durable journal, land lock and reconciliation for F-068. */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const store = require("../templates/scripts/qa/orchestrator-store");

function tmpRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "orch-store-"));
}
function input(over = {}) {
  return {
    feature: "F-1",
    phase: "ready",
    priority: "P3",
    branch: "f-1",
    worktree: "/tmp/f-1",
    owned: ["src/a.js"],
    contracts: ["UserSchema"],
    ...over,
  };
}

test("createJob is idempotent and persists one journal entry", () => {
  const root = tmpRoot();
  const first = store.createJob(root, input({ phase: undefined }), { now: 1000 });
  assert.equal(first.created, true);
  assert.equal(first.job.state, "queued");
  assert.equal(first.job.phase, "implement");
  const again = store.createJob(root, input({ phase: undefined }), { now: 2000 });
  assert.equal(again.created, false);
  assert.equal(again.job.enqueuedAt, 1000);
  const state = store.readState(root);
  assert.equal(Object.keys(state.jobs).length, 1);
  assert.ok(fs.existsSync(store.eventsPath(root)));
});

test("transitionJob enforces the state machine and appends an event", () => {
  const root = tmpRoot();
  store.createJob(root, input({ state: "ready" }), { now: 1000 });
  const ok = store.transitionJob(root, "F-1:ready", "landing", { code: "land" }, { now: 1100 });
  assert.equal(ok.ok, true);
  const bad = store.transitionJob(root, "F-1:ready", "running", {}, { now: 1200 });
  assert.equal(bad.ok, false);
  assert.equal(bad.code, "illegal_transition");
  const events = store.readEvents(root);
  assert.ok(events.some((e) => e.type === "transition" && e.from === "ready" && e.to === "landing"));
});

test("land lock is single-flight, names the holder, and releases only its holder", () => {
  const root = tmpRoot();
  const first = store.acquireLandLock(root, { holder: "one", feature: "F-1" }, { now: 1000 });
  assert.equal(first.acquired, true);
  const second = store.acquireLandLock(root, { holder: "two" }, { now: 1000 });
  assert.equal(second.acquired, false);
  assert.match(second.reason, /one/);
  assert.equal(store.releaseLandLock(root, "two").ok, false);
  assert.equal(store.releaseLandLock(root, "one").ok, true);
  assert.equal(store.readLandLock(root), null);
});

test("a dead-pid land lock is reclaimed exactly once", () => {
  const root = tmpRoot();
  fs.mkdirSync(store.landLockDir(root), { recursive: true });
  fs.writeFileSync(
    path.join(store.landLockDir(root), "holder.json"),
    JSON.stringify({
      holder: "ghost",
      pid: 999999,
      bootId: "other-boot",
      startedAt: 1,
      heartbeatAt: 1,
      ttlMs: 1000,
    })
  );
  const lock = store.acquireLandLock(root, { holder: "real" }, { now: 5000 });
  assert.equal(lock.acquired, true);
  assert.equal(store.readLandLock(root).holder, "real");
});

test("pause/resume is durable", () => {
  const root = tmpRoot();
  store.setPause(root, "provider_funds", "insufficient balance", { now: 1000 });
  assert.equal(store.readState(root).paused.reason, "provider_funds");
  store.setPause(root, null, null, { now: 2000 });
  assert.equal(store.readState(root).paused, null);
});

test("reconcile classifies landed, unknown push and retry against remote truth", () => {
  const root = tmpRoot();
  const base = { feature: "F-1", phase: "ready", state: "landing", branch: "f-1", baseSha: "base" };
  const landed = store.reconcileJob(root, base, { remoteSha: "head", branchSha: "head" });
  assert.equal(landed.state, "landed");
  const unknown = store.reconcileJob(root, base, { remoteSha: "other", branchSha: "head" });
  assert.equal(unknown.state, "unknown_push");
  const retry = store.reconcileJob(
    root,
    { ...base, baseSha: "remote-prev" },
    { remoteSha: "remote-prev", branchSha: "head" }
  );
  assert.equal(retry.state, "retry");
  assert.equal(store.reconcileJob(root, { ...base, state: "ready" }).state, "untouched");
});

test("event log rotation keeps five bounded files non-destructively", () => {
  const root = tmpRoot();
  const file = store.eventsPath(root);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const big = "x".repeat(2 * 1024 * 1024 + 10);
  for (let i = 0; i < 6; i++) {
    fs.writeFileSync(file, JSON.stringify({ ts: i, marker: `gen-${i}`, pad: big }) + "\n");
    store.appendEvent(root, { type: "test", marker: `event-${i}` });
  }
  const dir = path.dirname(file);
  const archives = fs.readdirSync(dir).filter((n) => /^events\.jsonl\.\d+$/.test(n)).sort();
  assert.deepEqual(archives, ["events.jsonl.1", "events.jsonl.2", "events.jsonl.3", "events.jsonl.4"]);
  assert.equal(fs.existsSync(file + ".5"), false);
  assert.match(fs.readFileSync(file + ".1", "utf8"), /gen-5/);
  assert.match(fs.readFileSync(file + ".4", "utf8"), /gen-2/);
});

test("corrupt or future-version state.json is backed up and degrades safely", () => {
  const root = tmpRoot();
  fs.mkdirSync(path.dirname(store.statePath(root)), { recursive: true });
  const realNow = Date.now;
  Date.now = () => 1700000000000;
  try {
    fs.writeFileSync(store.statePath(root), "{not-json");
    const empty = store.readState(root);
    assert.deepEqual(empty.jobs, {});
    const backups = fs.readdirSync(path.dirname(store.statePath(root))).filter((n) => /^\.state\.corrupt\.\d+\.json$/.test(n));
    assert.equal(backups.length, 1);
    assert.equal(fs.readFileSync(path.join(path.dirname(store.statePath(root)), backups[0]), "utf8"), "{not-json");

    fs.writeFileSync(store.statePath(root), JSON.stringify({ version: 99, jobs: { A: { id: "A" } } }));
    const future = store.readState(root);
    assert.deepEqual(future.jobs, {});
    const allBackups = fs.readdirSync(path.dirname(store.statePath(root))).filter((n) => /^\.state\.corrupt\.\d+\.json$/.test(n));
    assert.equal(allBackups.length, 2, "same-millisecond backups must not overwrite each other");
  } finally {
    Date.now = realNow;
  }
});

test("attempt traces are separate JSON files with prompt hashes and last-20 retention", () => {
  const root = tmpRoot();
  const job = { id: "F-1:implement", feature: "F-1", phase: "implement", step: 0 };
  for (let i = 0; i < 25; i++) {
    store.writeAttempt(root, job, { id: `attempt-${String(i).padStart(2, "0")}`, ok: true, stdout_tail: "tail", prompt: "secret prompt text" });
  }
  const attempts = store.readAttempts(root, "F-1");
  assert.equal(attempts.length, 20);
  assert.ok(attempts[0].attemptId >= "attempt-05");
  const raw = fs.readFileSync(path.join(store.attemptsDir(root, "F-1"), attempts[attempts.length - 1].attemptId + ".json"), "utf8");
  assert.match(raw, /prompt_hash/);
  assert.doesNotMatch(raw, /secret prompt text/);
  assert.equal(store.readState(root).jobs["F-1:implement"], undefined, "attempts stay out of state.json");
});

test("reconcileJournal reclaims orphaned running/admitted jobs with a dead lease", () => {
  const root = tmpRoot();
  store.createJob(root, { feature: "F-1", phase: "implement", state: "running", worktree: root, step: 2 }, { now: 1000 });
  store.updateJob(root, "F-1:implement", { step: 2 }, { now: 1000 });
  const leaseFile = store.workerLeasePath(root, "F-1:implement");
  fs.mkdirSync(path.dirname(leaseFile), { recursive: true });
  fs.writeFileSync(
    leaseFile,
    JSON.stringify({ jobId: "F-1:implement", pid: 999999, bootId: "old-boot", procStart: "1", worktree: root, heartbeatAt: 1000, ttlMs: 1000 })
  );
  const out = store.reconcileJournal(root, { now: 100000 });
  assert.ok(out.some((o) => o.id === "F-1:implement" && o.code === "worker_crashed"));
  const job = store.readState(root).jobs["F-1:implement"];
  assert.equal(job.state, "retry_wait");
  assert.equal(job.code, "worker_crashed");
  assert.equal(job.step, 2);
  assert.equal(fs.existsSync(leaseFile), false);
  assert.ok(store.readEvents(root).some((e) => e.type === "reconcile_crash"));

  // absent lease + grace window
  store.createJob(root, { feature: "F-2", phase: "implement", state: "running", worktree: root }, { now: 1000 });
  const out2 = store.reconcileJournal(root, { now: 1000 + store.WORKER_LEASE_GRACE_MS + 1 });
  assert.ok(out2.some((o) => o.id === "F-2:implement"));
  assert.equal(store.readState(root).jobs["F-2:implement"].state, "retry_wait");
});
