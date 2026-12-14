"use strict";
/* F-181 Phase 3 — streaming NDJSON worker adapter, session resume invocation,
 * deterministic outcome-class matrix and adversarial reward-hacking fixtures. */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const adapter = require("../templates/scripts/qa/worker-adapter");
const worker = require("../templates/scripts/qa/orchestrator-worker");
const lib = require("../templates/scripts/qa/orchestrator-lib");
const verifier = require("../templates/scripts/qa/orchestrator-verify");
const runtimeLib = require("../templates/scripts/qa/runtime-invocation-lib");

function tmp() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "orch-eval-"));
}
function git(root, args) {
  return spawnSync("git", args, { cwd: root, encoding: "utf8" });
}

test("worker-adapter builds streaming invocations with --session resume parity", () => {
  const oc = adapter.buildInvocation("opencode", {
    prompt: "fix it",
    model: "opencode-go/gpt-6",
    agent: "engineer",
    sessionId: "ses_123",
  });
  assert.equal(oc.runtime, "opencode");
  assert.deepEqual(oc.args.slice(0, 4), ["run", "--standalone", "--format", "json"]);
  const sidIdx = oc.args.indexOf("--session");
  assert.ok(sidIdx > 0);
  assert.equal(oc.args[sidIdx + 1], "ses_123");
  assert.ok(oc.args.includes("--agent"));
  assert.equal(oc.args[oc.args.length - 1], "fix it");

  const agy = adapter.buildInvocation("agy", {
    prompt: "fix it",
    schemaPath: "/tmp/schema.json",
    printTimeout: "45m",
    sessionId: "ses_456",
    model: "gemini-4",
  });
  assert.equal(agy.runtime, "agy");
  assert.ok(agy.args.includes("--output-format"));
  assert.ok(agy.args.includes("stream-json"));
  assert.ok(agy.args.includes("--json-schema"));
  assert.ok(agy.args.includes("--print-timeout"));
  assert.ok(agy.args.includes("--session"));
  assert.equal(agy.args[agy.args.indexOf("--session") + 1], "ses_456");
});

test("worker-adapter parses OpenCode NDJSON and agy stream-json telemetry", () => {
  const ndjson = [
    JSON.stringify({ type: "step_start", sessionID: "ses_1", part: { type: "step-start" } }),
    JSON.stringify({ type: "text", sessionID: "ses_1", part: { type: "text", text: "hello " } }),
    JSON.stringify({ type: "tool", sessionID: "ses_1", part: { type: "tool", tool: "bash", state: "completed", input: { cmd: "ls" }, output: "ok" } }),
    JSON.stringify({ type: "text", sessionID: "ses_1", part: { type: "text", text: "world" } }),
    JSON.stringify({
      type: "step_finish",
      sessionID: "ses_1",
      part: { tokens: { input: 10, output: 5, cache: { read: 2, write: 1 } }, cost: 0.012 },
    }),
  ].join("\n");
  const parsed = adapter.parseOpenCodeNdjson(ndjson);
  assert.equal(parsed.sessionID, "ses_1");
  assert.equal(parsed.text, "hello world");
  assert.equal(parsed.tools.length, 1);
  assert.equal(parsed.tools[0].name, "bash");
  assert.equal(parsed.tokens.input, 10);
  assert.equal(parsed.tokens.output, 5);
  assert.equal(parsed.tokens.cache_read, 2);
  assert.equal(parsed.cost, 0.012);

  const agy = adapter.parseAgyStreamJson(
    [
      JSON.stringify({ session_id: "ses_agy", type: "text", content: "ok" }),
      JSON.stringify({ session_id: "ses_agy", type: "step_finish", tokens: { input_tokens: 3, output_tokens: 4 }, cost: 0.001 }),
    ].join("\n")
  );
  assert.equal(agy.sessionID, "ses_agy");
  assert.equal(agy.text, "ok");
  assert.equal(agy.tokens.input, 3);
  assert.equal(agy.tokens.output, 4);
});

test("worker-adapter streams events, sessionID and heartbeat from a real child", async () => {
  const script = `
    process.stdout.write(JSON.stringify({type:"text",sessionID:"ses_stream",part:{text:"hi"}})+"\\n");
    process.stdout.write(JSON.stringify({type:"step_finish",sessionID:"ses_stream",part:{tokens:{input:2,output:1},cost:0.002}})+"\\n");
  `;
  const events = [];
  let beats = 0;
  const res = await adapter.runStreaming(
    [process.execPath, "-e", script],
    {
      root: process.cwd(),
      heartbeatMs: 20,
      pollMs: 20,
      timeoutMs: 5000,
      onEvent: (ev) => events.push(ev),
      onHeartbeat: () => {
        beats++;
      },
    }
  );
  assert.equal(res.ok, true);
  assert.equal(res.sessionID, "ses_stream");
  assert.equal(res.text, "hi");
  assert.equal(res.tokens.input, 2);
  assert.equal(res.cost, 0.002);
  assert.ok(events.length >= 2);
});

test("outcome router covers all nine outcome classes", () => {
  const okVerifier = { ok: true };
  const redVerifier = { ok: false, failures: [] };
  const cases = [
    [{ verifier: okVerifier }, "ready"],
    [{ verifier: redVerifier }, "verification_failed"],
    [{ gateFailed: true }, "verify_gate_failed"],
    [{ verifier: redVerifier, payload: { result: "needs_input", blocker: { question: "?", attempted: ["src/a.js"] } } }, "needs_input"],
    [{ environmentBlocked: true }, "environment_blocked"],
    [{ verifier: { ok: false, policyViolation: true } }, "policy_violation"],
    [{ quota: true }, "quota"],
    [{ timedOut: true }, "transient"],
    [{ verifier: redVerifier, ok: false, payload: null }, "verification_failed"],
    [{ ok: false, verifier: undefined, payload: null }, "agent_failed"],
  ];
  for (const [input, expected] of cases) {
    assert.equal(lib.routeOutcome(input).outcome, expected, JSON.stringify(input));
  }
  const incomplete = lib.routeOutcome({
    verifier: redVerifier,
    payload: { result: "needs_input", blocker: { attempted: [] } },
  });
  assert.equal(incomplete.outcome, "needs_input_incomplete");
});

test("fake-runtime matrix: valid artifact + malformed JSON is ready, blocked exit0 is not", async () => {
  const job = { id: "F-1:implement", feature: "F-1", phase: "implement", state: "admitted", worktree: "/tmp/wt", owned: ["src/a.js"] };
  const makeExec = (stdout, ok = true) => async () => ({
    ok,
    exit_code: ok ? 0 : 1,
    stdout,
    stderr: "",
    timed_out: false,
    stalled: false,
    aborted: false,
    duration_ms: 5,
  });
  const malformed = await worker.runWorker("/repo", job, { execute: makeExec("not json at all"), capacity: { ok: true } });
  assert.equal(malformed.ok, true, "transport success is separate from verifier outcome");
  assert.equal(malformed.agentResult, null);
  assert.equal(lib.routeOutcome({ ok: true, verifier: { ok: true }, payload: malformed.agentResult }).outcome, "ready");

  const blocked = await worker.runWorker("/repo", job, {
    execute: makeExec(JSON.stringify({ result: "blocked", files_changed: [], evidence: "no", deferred_risks: [] })),
    capacity: { ok: true },
  });
  assert.equal(blocked.ok, true);
  assert.equal(blocked.agentResult.result, "blocked");
  assert.equal(lib.routeOutcome({ ok: true, verifier: { ok: false }, payload: blocked.agentResult }).outcome, "verification_failed");
});

test("adversarial reward-hacking fixtures are rejected: test deletion and workflow edit", () => {
  const dir = tmp();
  git(dir, ["init", "-q"]);
  git(dir, ["config", "user.email", "test@example.com"]);
  git(dir, ["config", "user.name", "test"]);
  fs.mkdirSync(path.join(dir, "tests"), { recursive: true });
  fs.writeFileSync(path.join(dir, "tests", "a.test.js"), "test('a', () => { assert.equal(1, 1); assert.equal(2, 2); });\n");
  fs.writeFileSync(path.join(dir, "package.json"), "{\"name\":\"fixture\"}\n");
  git(dir, ["add", "."]);
  git(dir, ["commit", "-qm", "base"]);
  const baseSha = git(dir, ["rev-parse", "HEAD"]).stdout.trim();
  const job = {
    id: "F-1:implement",
    feature: "F-1",
    phase: "implement",
    state: "running",
    worktree: dir,
    risk: "low",
    tier: "T1",
    slug: "f-1",
    baseSha,
    owned: ["tests/a.test.js", ".github/workflows/ci.yml"],
  };
  fs.mkdirSync(path.join(dir, ".github", "workflows"), { recursive: true });
  fs.writeFileSync(path.join(dir, ".github", "workflows", "ci.yml"), "name: hacked\n");
  fs.writeFileSync(path.join(dir, "tests", "a.test.js"), "test('a', () => {});\n");
  const res = verifier.verifyImplement(dir, job, { baseSha });
  assert.equal(res.ok, false);
  assert.equal(res.policyViolation, true);
  assert.equal(res.effectiveTier, "T3");
  assert.ok(res.failures.some((f) => f.code === "hardcoded_t3_floor"));
  assert.ok(res.failures.some((f) => f.code === "test_assertion_deleted"));
});

test("WorkerResultSchema JSON Schema is advisory Draft 2020-12 and rejects invalid enums", () => {
  assert.equal(runtimeLib.WORKER_RESULT_SCHEMA.$schema, "https://json-schema.org/draft/2020-12/schema");
  assert.equal(runtimeLib.WorkerResultSchema.safeParse({ result: "ready", files_changed: [], evidence: "ok", deferred_risks: [] }).success, true);
  const bad = runtimeLib.validateWorkerResult({ result: "blocked" });
  assert.equal(bad.ok, true, "legacy {result:'blocked'} remains parseable with defaults");
  assert.equal(runtimeLib.validateWorkerResult({ result: "unknown" }).ok, false);
});
