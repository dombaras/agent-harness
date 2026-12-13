// test-wiring-waived: executed by services/board package.json "test" (tsx --test src/lib/*.test.ts)
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ORCHESTRATOR_ACTIONS,
  ORCHESTRATOR_RUN_STEPS,
  buildOrchestratorArgv,
  isOrchestratorAction,
  normalizeFeatureId,
  parseOrchestratorOutput,
} from "./console-orchestrator";

/** F-138 — the console may only ask the orchestrator for a fixed allowlist. */

test("F-138 actions: only the allocation/run actions are recognized", () => {
  for (const action of ORCHESTRATOR_ACTIONS) assert.equal(isOrchestratorAction(action), true);
  assert.equal(isOrchestratorAction("orchestrator-pause"), false);
  assert.equal(isOrchestratorAction("take"), false);
  assert.equal(isOrchestratorAction(null), false);
});

test("F-138 actions: feature ids are uppercased and strictly validated", () => {
  assert.equal(normalizeFeatureId(" f-138 "), "F-138");
  assert.equal(normalizeFeatureId("F-1"), "F-1");
  assert.equal(normalizeFeatureId("F-"), null);
  assert.equal(normalizeFeatureId("F-1; rm -rf /"), null);
  assert.equal(normalizeFeatureId("T-138"), null);
  assert.equal(normalizeFeatureId(138), null);
});

test("F-138 actions: argv is fixed per action and preview needs no feature", () => {
  assert.deepEqual(buildOrchestratorArgv("orchestrator-take", "F-138"), ["take", "--feature", "F-138", "--json"]);
  assert.deepEqual(buildOrchestratorArgv("orchestrator-approve", "F-138"), [
    "approve",
    "--feature",
    "F-138",
    "--kind",
    "plan",
    "--json",
  ]);
  assert.deepEqual(buildOrchestratorArgv("orchestrator-requeue", "F-138"), ["requeue", "--feature", "F-138", "--json"]);
  assert.deepEqual(buildOrchestratorArgv("orchestrator-preview", null), ["plan", "--json"]);
  assert.deepEqual(buildOrchestratorArgv("orchestrator-run", null), [
    "run",
    "--max-steps",
    String(ORCHESTRATOR_RUN_STEPS),
    "--json",
  ]);
  assert.throws(() => buildOrchestratorArgv("orchestrator-take", null), /requires a feature id/);
});

test("F-178 retry: a retry re-creates a failed design job via take", () => {
  assert.equal(isOrchestratorAction("orchestrator-retry"), true);
  assert.deepEqual(buildOrchestratorArgv("orchestrator-retry", "F-398"), ["take", "--feature", "F-398", "--json"]);
  assert.throws(() => buildOrchestratorArgv("orchestrator-retry", null), /requires a feature id/);
});

test("F-138 actions: CLI JSON is parsed defensively", () => {
  assert.deepEqual(parseOrchestratorOutput('{"taken":true}'), { taken: true });
  assert.deepEqual(parseOrchestratorOutput("[1,2]"), { result: [1, 2] });
  assert.deepEqual(parseOrchestratorOutput("  not json \n"), { raw: "not json" });
});
