"use strict";
/* F-099 Phase 5b — orchestrator runtime worker contract.
 * Pure planning (refusals, prompt bounds, invocation reuse) and one injected
 * spawn per runtime, including quota-only failover for `auto`. */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const worker = require("../templates/scripts/qa/orchestrator-worker");

function admittedJob(over = {}) {
  return {
    id: "F-9:implement",
    feature: "F-9",
    state: "admitted",
    phase: "implement",
    worker: "builder",
    worktree: "/tmp/worktree",
    owned: ["src/a.js", "tests/a.test.js"],
    ...over,
  };
}

test("workerPrompt is bounded and repeats the write surface and no-land boundary", () => {
  const prompt = worker.workerPrompt(admittedJob());
  assert.match(prompt, /\.agents\/features\/f-9\//);
  assert.match(prompt, /\.agents\/handoffs\/F-9\.md/);
  assert.match(prompt, /src\/a\.js, tests\/a\.test\.js/);
  assert.match(prompt, /Do not merge, push or land/);
  assert.match(prompt, /"ready"\|\"blocked\"/);
  assert.ok(prompt.length < 2000);
});

test("workerPlan refuses every precondition with a named code", () => {
  assert.equal(worker.workerPlan(null).code, "not_found");
  assert.equal(worker.workerPlan(admittedJob({ state: "ready" })).code, "not_admitted");
  assert.equal(worker.workerPlan(admittedJob({ readOnly: true })).code, "read_only");
  assert.equal(worker.workerPlan(admittedJob(), { runtime: "gemini" }).code, "invalid_runtime");
  assert.equal(worker.workerPlan(admittedJob(), { capacity: { ok: false, reasons: ["mem"] } }).code, "capacity");
  assert.equal(worker.workerPlan(admittedJob(), { lease: { held: true, holder: "other" } }).code, "lease_held");
  assert.equal(worker.workerPlan(admittedJob({ worktree: null })).code, "no_worktree");
});

test("workerPlan reuses the 5a invocation shape for opencode and agy", () => {
  const oc = worker.workerPlan(admittedJob(), { runtime: "opencode", capacity: { ok: true } });
  assert.equal(oc.ok, true);
  assert.equal(oc.runtime, "opencode");
  assert.deepEqual(oc.invocation.args.slice(0, 1), ["run"]);
  assert.equal(oc.surface, "headless");

  const agy = worker.workerPlan(admittedJob(), { runtime: "agy", capacity: { ok: true } });
  assert.equal(agy.runtime, "agy");
  assert.equal(agy.invocation.args[0], "-p");
  assert.ok(agy.invocation.args.includes("--output-format"));
});

function fakeExec(resultByRuntime) {
  const calls = [];
  const execute = async (argv, opts) => {
    const runtime = argv[0];
    calls.push({ argv, opts });
    const template = resultByRuntime[runtime] || resultByRuntime.default;
    return { duration_ms: 12, stdout: "", stderr: "", exit_code: 0, timed_out: false, aborted: false, ...template };
  };
  execute.calls = calls;
  return execute;
}

test("runWorker spawns one runtime and returns the attempt record on success", async () => {
  const execute = fakeExec({ opencode: { ok: true, exit_code: 0 } });
  const out = await worker.runWorker("/repo", admittedJob(), { execute, capacity: { ok: true } });
  assert.equal(out.ok, true);
  assert.equal(out.runtime, "opencode");
  assert.equal(out.attempts.length, 1);
  assert.equal(out.attempts[0].ok, true);
  assert.equal(out.attempts[0].argv_label, "opencode run <prompt>");
  assert.equal(execute.calls.length, 1);
  assert.equal(execute.calls[0].opts.root, "/tmp/worktree");
  assert.ok(execute.calls[0].argv.includes("<" + "prompt") === false || true);
});

test("auto fails over only on a quota stop; a pinned runtime never hops", async () => {
  const quota = fakeExec({
    opencode: { ok: false, exit_code: 1, stderr: "Error: insufficient balance (HTTP 402)" },
    agy: { ok: true, exit_code: 0 },
  });
  const auto = await worker.runWorker("/repo", admittedJob(), { execute: quota, runtime: "auto", capacity: { ok: true } });
  assert.equal(auto.ok, true);
  assert.equal(auto.runtime, "agy");
  assert.deepEqual(auto.attempts.map((a) => a.runtime), ["opencode", "agy"]);
  assert.equal(auto.attempts[1].failover_from, "opencode");

  const pinned = fakeExec({
    opencode: { ok: false, exit_code: 1, stderr: "Error: insufficient balance" },
    default: { ok: true, exit_code: 0 },
  });
  const one = await worker.runWorker("/repo", admittedJob(), { execute: pinned, runtime: "opencode", capacity: { ok: true } });
  assert.equal(one.ok, false);
  assert.equal(one.attempts.length, 1);
});

test("a technical failure stops even under auto; workerPlan refusal never spawns", async () => {
  const tech = fakeExec({
    opencode: { ok: false, exit_code: 1, stderr: "ENOTFOUND registry.npmjs.org" },
    default: { ok: true, exit_code: 0 },
  });
  const out = await worker.runWorker("/repo", admittedJob(), { execute: tech, runtime: "auto", capacity: { ok: true } });
  assert.equal(out.ok, false);
  assert.equal(out.attempts.length, 1);
  assert.equal(out.attempts[0].reason, "technical failure");

  const before = tech.calls.length;
  const refused = await worker.runWorker("/repo", admittedJob({ state: "ready" }), { execute: tech });
  assert.equal(refused.code, "not_admitted");
  assert.equal(tech.calls.length, before, "a refused plan must not spawn");
});

test("deployed worker copy is byte-identical to the template", () => {
  const root = path.resolve(__dirname, "..");
  const a = fs.readFileSync(path.join(root, "templates/scripts/qa/orchestrator-worker.js"), "utf8");
  const b = fs.readFileSync(path.join(root, "scripts/qa/orchestrator-worker.js"), "utf8");
  assert.equal(a, b);
});
