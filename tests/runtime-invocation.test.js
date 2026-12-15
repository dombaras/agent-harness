"use strict";
/* Shared runtime invocation contract (F-099 Phase 5b extraction of the F-092
 * Phase 5a contract). Pure by design: no process, no clock, no fs. */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const lib = require("../templates/scripts/qa/runtime-invocation-lib");

test("runtime-invocation: single runtime pins and auto is the only failover consent", () => {
  assert.deepEqual(lib.resolveRepairRuntime("opencode"), { requested: "opencode", order: ["opencode"], failover: false });
  assert.deepEqual(lib.resolveRepairRuntime("agy"), { requested: "agy", order: ["agy"], failover: false });
  assert.deepEqual(lib.resolveRepairRuntime("auto"), { requested: "auto", order: ["opencode", "agy"], failover: true });
  assert.deepEqual(lib.resolveRepairRuntime(undefined, { repair: { agent: "agy" } }), {
    requested: "agy",
    order: ["agy"],
    failover: false,
  });
  assert.throws(() => lib.resolveRepairRuntime("gemini"), /invalid agent/);
});

test("runtime-invocation: opencode and agy argv shapes never share a string shell", () => {
  const oc = lib.buildRepairInvocation("opencode", { prompt: "fix it" });
  assert.equal(oc.bin, "opencode");
  assert.deepEqual(oc.args, ["run", "fix it"]);
  assert.equal(oc.label, "opencode run <prompt>");

  const ocModel = lib.buildRepairInvocation("opencode", { prompt: "p", model: "m" });
  assert.deepEqual(ocModel.args, ["run", "-m", "m", "p"]);

  const agy = lib.buildRepairInvocation("agy", { prompt: "p", schemaPath: "s.json", model: "m" });
  assert.equal(agy.bin, "agy");
  assert.deepEqual(agy.args, ["-p", "p", "--output-format", "json", "--json-schema", "s.json", "--model", "m"]);
  assert.match(agy.label, /agy -p <prompt> --output-format json/);
  assert.throws(() => lib.buildRepairInvocation("nope", {}), /unknown repair runtime/);
});

test("runtime-invocation: quota is the only failover class; technical failures stop", () => {
  assert.equal(lib.classifyRepairResult({ ok: true }).outcome, "passed");
  assert.equal(lib.classifyRepairResult({ aborted: true }).outcome, "aborted");
  assert.equal(lib.classifyRepairResult({ timed_out: true }).outcome, "timeout");

  const quota = lib.classifyRepairResult({ ok: false, stderr: "Error: insufficient balance (HTTP 402)" });
  assert.equal(quota.outcome, "quota");
  assert.equal(quota.quota, true);
  assert.equal(quota.technical, false);

  const tech = lib.classifyRepairResult({ ok: false, stderr: "ENOTFOUND registry.npmjs.org" });
  assert.equal(tech.outcome, "technical");
  assert.equal(tech.quota, false);

  const plain = lib.classifyRepairResult({ ok: false, exit_code: 1 });
  assert.equal(plain.outcome, "failed");
  assert.equal(plain.reason, "exit 1");
});

test("runtime-invocation: structured finish parsing tolerates stream noise per runtime", () => {
  assert.deepEqual(lib.parseRepairAgentResult("agy", '{"result":"repaired"}'), { result: "repaired" });
  assert.deepEqual(lib.parseRepairAgentResult("agy", 'log line\n{"result":"blocked"}\n'), { result: "blocked" });
  assert.deepEqual(lib.parseRepairAgentResult("opencode", '{"result":"repaired"}\nlog line'), { result: "repaired" });
  assert.equal(lib.parseRepairAgentResult("agy", "not json"), null);
  assert.equal(lib.parseRepairAgentResult("agy", ""), null);
});

test("runtime-invocation: JobBrief and Preflight schemas validate boundaries", () => {
  assert.equal(lib.validateJobBrief({ task: "do x", title: "T" }).ok, true);
  assert.equal(lib.validateJobBrief({ task: "" }).ok, false);
  assert.equal(lib.validateJobBrief({ title: "no task" }).ok, false);
  assert.equal(lib.PreflightSchema.safeParse({ ok: true, worktree: "/w", failures: [] }).success, true);
  assert.equal(lib.PreflightSchema.safeParse({ ok: "yes" }).success, false);
});

test("runtime-invocation: deployed copy is byte-identical to the template", () => {
  const root = path.resolve(__dirname, "..");
  const template = fs.readFileSync(path.join(root, "templates/scripts/qa/runtime-invocation-lib.js"), "utf8");
  const deployed = fs.readFileSync(path.join(root, "scripts/qa/runtime-invocation-lib.js"), "utf8");
  assert.equal(deployed, template);
});
