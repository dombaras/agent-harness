import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { AGENT_LANES, readAgentLoop, type AgentLane } from "../../../lib/agent-loop";

/** `process.env` is typed read-only; this alias keeps the test's env juggling typed. */
const env = process.env as Record<string, string | undefined>;

/**
 * F-399 — the agent-loop reader is a hermetic, DB-free server module. Each test
 * runs it against a temp fixture cwd, so the independent oracle is the fixture's
 * own values, then restores cwd + env and removes the temp dir.
 */

const NIGHTLY_FAIL = {
  verdict: "fail",
  startedAt: "2026-01-01T00:00:00.000Z",
  finishedAt: "2026-01-01T00:05:00.000Z",
  durationMs: 300000,
  phases: [{ name: "web-e2e", status: "fail", ms: 100 }],
  failures: [{ flow: "checkout", reason: "boom" }],
};

const HEAL_STATE = {
  items: [
    { source: "ci", state: "fixing", signature: "sig-ci", last_seen: "2026-01-01T00:04:00.000Z" },
    { source: "heal", state: "escalated", signature: "sig-heal", last_seen: "2026-01-01T00:03:00.000Z" },
  ],
  samples: [
    { source: "heal", name: "gate_pass_rate", value: 0.8, unit: "ratio", at: "2026-01-01T00:04:00.000Z" },
    { source: "heal", name: "gate_pass_rate", value: 0.9, unit: "ratio", at: "2026-01-01T00:06:00.000Z" },
  ],
  consecutive_failures: 1,
};

const ORCHESTRATOR_STATE = {
  paused: null,
  jobs: {
    "F-101-implement": {
      id: "F-101-implement",
      feature: "F-101",
      phase: "implement",
      state: "queued",
      priority: "P2",
      enqueuedAt: 1767225600000,
      readyAt: 1767225600000,
      updatedAt: 1767225600000,
    },
    "F-102-implement": {
      id: "F-102-implement",
      feature: "F-102",
      phase: "implement",
      state: "queued",
      priority: "P3",
      enqueuedAt: 1767225660000,
      readyAt: 1767225660000,
      updatedAt: 1767225660000,
    },
  },
};

const ORCHESTRATOR_EVENTS = [
  { ts: 1767225600000, type: "enqueue", id: "F-101", phase: "implement" },
  { ts: 1767225660000, type: "transition", id: "F-102", from: "running", to: "landed" },
].map((event) => JSON.stringify(event)).join("\n") + "\n";

type TempFile = string | Record<string, unknown>;

async function withTempRoot(files: Record<string, TempFile>, run: () => Promise<void>): Promise<void> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "f399-"));
  const prevCwd = process.cwd();
  const prevNodeEnv = env.NODE_ENV;
  const prevVercel = env.VERCEL;
  try {
    fs.mkdirSync(path.join(dir, ".agents"), { recursive: true });
    fs.mkdirSync(path.join(dir, ".serve"), { recursive: true });
    for (const [rel, content] of Object.entries(files)) {
      const full = path.join(dir, rel);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, typeof content === "string" ? content : JSON.stringify(content));
    }
    process.chdir(dir);
    await run();
  } finally {
    process.chdir(prevCwd);
    if (prevNodeEnv === undefined) delete env.NODE_ENV;
    else env.NODE_ENV = prevNodeEnv;
    if (prevVercel === undefined) delete env.VERCEL;
    else env.VERCEL = prevVercel;
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function byLane(lanes: AgentLane[]): Record<string, AgentLane> {
  return Object.fromEntries(lanes.map((lane) => [lane.lane, lane]));
}

test("F-399: populated snapshot separates running vs last state per lane", async () => {
  await withTempRoot(
    {
      ".agents/qa-runs/nightly/latest.json": NIGHTLY_FAIL,
      ".agents/qa-runs/heal/state.json": HEAL_STATE,
      ".agents/feedback.json": { schema: "feedback-policy/1", kill_switch: false },
      ".agents/auto-checkpoint.json": { feature: "F-399", activity: "turn 4", at: "2026-01-01T00:05:00.000Z" },
      ".serve/orchestrator/state.json": ORCHESTRATOR_STATE,
      ".serve/orchestrator/events.jsonl": ORCHESTRATOR_EVENTS,
      ".serve/run-loop.pid": { pid: process.pid, name: "run-loop", cmd: "agent-harness run" },
    },
    async () => {
      env.NODE_ENV = "development";
      delete env.VERCEL;

      const res = await readAgentLoop();
      assert.equal(res.environment, "development");
      assert.equal(res.localArtifactsAvailable, true);
      assert.equal(res.limitation, null);
      assert.equal(res.lanes.length, AGENT_LANES.length);

      const lanes = byLane(res.lanes);
      assert.equal(lanes["run-loop"].status, "running");
      assert.equal(lanes.nightly.lastResult, "fail");
      assert.equal(lanes.heal.lastResult, "fail"); // one escalated item
      assert.equal(lanes.feedback.status, "running"); // one open item
      assert.equal(lanes.orchestrator.status, "running");
      assert.equal(lanes.orchestrator.lastResult, "pass");

      // A reported failure is never presented as healthy.
      assert.equal(res.verdict.overall, "attention");
      assert.match(res.verdict.reason, /nightly|heal/);

      // Queue preserves order and marks exactly the first eligible item next.
      assert.equal(res.queue.length, 2);
      assert.equal(res.queue[0].feature, "F-101");
      assert.equal(res.queue[0].next, true);
      assert.equal(res.queue[1].next, false);

      // Timeline is newest-first and includes the landing.
      assert.ok(res.timeline.length >= 2);
      assert.ok(res.timeline.some((entry) => entry.kind === "landing"));

      // Metrics expose value/unit/source/observedAt and never invent a cost total.
      const passRate = res.metrics.find((metric) => metric.key === "gate_pass_rate");
      assert.equal(passRate?.value, 0.9);
      assert.equal(passRate?.unit, "ratio");
      assert.equal(passRate?.source, "heal");
      assert.ok(passRate?.observedAt);
      const cost = res.metrics.find((metric) => metric.key === "cost_per_feature_usd");
      assert.equal(cost?.value, null);
      assert.equal(cost?.partial, true);

      // Local controls are offered in development.
      assert.ok(res.controls.every((control) => control.available));
    },
  );
});

test("F-399: deployed guard returns an explicit limitation and no local controls", async () => {
  await withTempRoot({}, async () => {
    env.NODE_ENV = "production";
    delete env.VERCEL;

    const res = await readAgentLoop();
    assert.equal(res.environment, "deployed");
    assert.equal(res.localArtifactsAvailable, false);
    assert.equal(res.limitation?.code, "local-telemetry-unavailable");
    assert.equal(res.verdict.overall, "unknown");
    assert.ok(res.controls.every((control) => !control.available));
    for (const lane of res.lanes) {
      assert.equal(lane.status, "unknown");
      assert.equal(lane.lastResult, "unknown");
    }
  });
});

test("F-399: VERCEL degrades even when NODE_ENV=development", async () => {
  await withTempRoot({ ".agents/qa-runs/nightly/latest.json": NIGHTLY_FAIL }, async () => {
    env.NODE_ENV = "development";
    env.VERCEL = "1";

    const res = await readAgentLoop();
    assert.equal(res.environment, "deployed");
    assert.equal(res.localArtifactsAvailable, false);
  });
});

test("F-399: malformed artifacts degrade to unknown without throwing", async () => {
  await withTempRoot(
    {
      ".agents/qa-runs/nightly/latest.json": "{ not json",
      ".serve/orchestrator/state.json": "{ not json",
    },
    async () => {
      env.NODE_ENV = "development";
      delete env.VERCEL;

      const res = await readAgentLoop();
      assert.equal(res.environment, "development");
      for (const lane of res.lanes) {
        assert.equal(lane.lastResult, "unknown");
      }
      // With no usable observation at all, report `unknown` — never a false healthy.
      assert.equal(res.verdict.overall, "unknown");
    },
  );
});

test("F-399: orchestrator pause and feedback kill switch surface as paused", async () => {
  await withTempRoot(
    {
      ".agents/feedback.json": { schema: "feedback-policy/1", kill_switch: true },
      ".serve/orchestrator/state.json": {
        paused: { reason: "operator pause", at: 1767225600000 },
        jobs: ORCHESTRATOR_STATE.jobs,
      },
    },
    async () => {
      env.NODE_ENV = "development";
      delete env.VERCEL;

      const res = await readAgentLoop();
      const lanes = byLane(res.lanes);
      assert.equal(lanes.feedback.status, "paused");
      assert.equal(lanes.heal.status, "paused");
      assert.equal(lanes.orchestrator.status, "paused");
      assert.match(res.verdict.reason, /feedback|heal|orchestrator/);
    },
  );
});
