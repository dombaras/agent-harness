// test-wiring-waived: executed by services/board package.json "test" (tsx --test src/lib/*.test.ts)
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  AGENT_LANES,
  FACTORY_STATIONS,
  buildFactoryView,
  buildHealView,
  factoryOriginOf,
  readAgentLoop,
  type AgentLane,
  type FactoryView,
} from "./agent-loop";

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
  const prevLocalConsole = env.BOARD_CONSOLE_LOCAL;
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
    if (prevLocalConsole === undefined) delete env.BOARD_CONSOLE_LOCAL;
    else env.BOARD_CONSOLE_LOCAL = prevLocalConsole;
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function byLane(lanes: AgentLane[]): Record<string, AgentLane> {
  return Object.fromEntries(lanes.map((lane) => [lane.lane, lane]));
}

const DAY = 24 * 60 * 60 * 1000;
const FACTORY_NOW = Date.UTC(2026, 0, 10, 12, 0, 0);

function byStation(factory: FactoryView): Record<string, string[]> {
  return Object.fromEntries(factory.stations.map((station) => [station.key, station.items.map((item) => item.feature)]));
}

test("F-399 factory: stations are ordered and journaled jobs land in the matching station", () => {
  const now = FACTORY_NOW;
  const factory = buildFactoryView({
    now,
    events: [],
    pause: null,
    approvals: {},
    landLock: null,
    jobs: [
      { feature: "F-201", phase: "intake", state: "queued", enqueuedAt: now - 1000 },
      { feature: "F-202", phase: "prep", state: "running", worker: "scout", enqueuedAt: now - 5000 },
      { feature: "F-203", phase: "implement", state: "queued", enqueuedAt: now - 60_000, reason: "waiting for a builder slot" },
      { feature: "F-204", phase: "verify", state: "admitted", worker: "verifier", enqueuedAt: now - 2000 },
      { feature: "F-205", phase: "implement", state: "landing", worker: "lander", enqueuedAt: now - 3000 },
      { feature: "F-206", phase: "implement", state: "landed", enqueuedAt: now - 4000 },
      { feature: "F-207", phase: "implement", state: "deployed", enqueuedAt: now - 4000 },
      { feature: "F-208", phase: "implement", state: "done", enqueuedAt: now - 4000 },
      { feature: "F-209", phase: "verify", state: "quarantined", enqueuedAt: now - 4000 },
    ],
  });

  assert.deepEqual(factory.stations.map((station) => station.key), [...FACTORY_STATIONS]);
  assert.deepEqual(byStation(factory), {
    intake: ["F-201"],
    design: ["F-202"],
    implement: ["F-203"],
    verify: ["F-204", "F-209"],
    land: ["F-205"],
    deploy: ["F-206", "F-207"],
  });

  const design = factory.stations.find((station) => station.key === "design")?.items[0];
  assert.equal(design?.running, true);
  assert.equal(design?.queued, false);
  assert.equal(design?.worker, "scout");
  assert.equal(design?.elapsedMs, 5000);

  const implement = factory.stations.find((station) => station.key === "implement")?.items[0];
  assert.equal(implement?.running, false);
  assert.equal(implement?.queued, true);
  assert.equal(implement?.elapsedMs, 60_000);
  assert.equal(implement?.reason, "waiting for a builder slot");

  const deployed = factory.stations.find((station) => station.key === "deploy")?.items.map((item) => item.state);
  assert.deepEqual(deployed, ["landed", "deployed"]);
});

test("F-399 factory: attention covers approval, pause, failure, quarantine, and a stale lander", () => {
  const now = FACTORY_NOW;
  const base = {
    now,
    events: [],
    landLock: null,
    jobs: [],
    approvals: {},
    pause: null,
  };
  const factory = buildFactoryView({
    ...base,
    jobs: [
      { feature: "F-211", phase: "design", state: "ready", risk: "high" },
      { feature: "F-212", phase: "design", state: "ready", risk: "high" },
      { feature: "F-213", phase: "implement", state: "failed", reason: "gate red" },
      { feature: "F-214", phase: "verify", state: "quarantined", reason: "two strikes" },
      { feature: "F-215", phase: "implement", state: "running" },
    ],
    approvals: { "F-212:plan": { by: "operator" } },
    pause: { reason: "provider_funds", detail: "top up" },
    landLock: { feature: "F-216", live: false },
  });

  const kinds = factory.attention.map((item) => item.kind).sort();
  assert.deepEqual(kinds, ["approval_required", "failed", "lander_stale", "paused", "quarantined"]);
  assert.ok(factory.attention.some((item) => item.kind === "approval_required" && item.feature === "F-211"));
  assert.equal(factory.attention.some((item) => item.feature === "F-212"), false);
  assert.ok(factory.attention.some((item) => item.kind === "failed" && item.feature === "F-213" && item.reason === "gate red"));
  assert.ok(factory.attention.some((item) => item.kind === "quarantined" && item.feature === "F-214"));
  assert.ok(factory.attention.some((item) => item.kind === "paused" && /provider_funds/.test(item.reason)));
  assert.ok(factory.attention.some((item) => item.kind === "lander_stale" && item.feature === "F-216"));

  const liveLander = buildFactoryView({ ...base, landLock: { feature: "F-217", live: true } });
  assert.equal(liveLander.attention.some((item) => item.kind === "lander_stale"), false);
  assert.equal(liveLander.attention.length, 0);
});

test("F-399 factory: 7-day health uses the median cycle and counts retries/failures in the window", () => {
  const now = FACTORY_NOW;
  const events = [
    { type: "enqueue", id: "a", ts: now - 6 * DAY },
    { type: "enqueue", id: "b", ts: now - 6 * DAY },
    { type: "enqueue", id: "c", ts: now - 6 * DAY },
    { type: "enqueue", id: "old", ts: now - 8 * DAY },
    { type: "transition", id: "a", to: "done", ts: now - 5 * DAY },
    { type: "transition", id: "b", to: "done", ts: now - 4 * DAY },
    { type: "transition", id: "c", to: "done", ts: now - 3 * DAY },
    { type: "transition", id: "old", to: "done", ts: now - 7.5 * DAY },
    { type: "transition", id: "a", to: "retry_wait", ts: now - 2 * DAY },
    { type: "transition", id: "x", to: "failed", ts: now - DAY },
  ];
  const factory = buildFactoryView({ now, events, pause: null, approvals: {}, landLock: null, jobs: [] });

  assert.equal(factory.health.window, "7d");
  assert.equal(factory.health.windowMs, 7 * DAY);
  assert.equal(factory.health.sampleSize, 3);
  assert.equal(factory.health.throughput, 3);
  assert.equal(factory.health.medianCycleMs, 2 * DAY);
  assert.equal(factory.health.retries, 1);
  assert.equal(factory.health.failures, 1);
});

test("F-399 factory: missing history and cost are unavailable, never zero; attributed cost is shown", () => {
  const now = FACTORY_NOW;
  const missing = buildFactoryView({
    now,
    events: null,
    pause: null,
    approvals: {},
    landLock: null,
    jobs: [],
  });
  assert.equal(missing.health.sampleSize, null);
  assert.equal(missing.health.throughput, null);
  assert.equal(missing.health.medianCycleMs, null);
  assert.equal(missing.health.retries, null);
  assert.equal(missing.health.failures, null);
  assert.equal(missing.health.cost.status, "unavailable");
  assert.equal("amount" in missing.health.cost, false);

  const readableEmpty = buildFactoryView({
    now,
    events: [],
    pause: null,
    approvals: {},
    landLock: null,
    jobs: [],
  });
  assert.equal(readableEmpty.health.sampleSize, 0);
  assert.equal(readableEmpty.health.throughput, 0);
  assert.equal(readableEmpty.health.medianCycleMs, null);

  const attributed = buildFactoryView({
    now,
    events: [],
    pause: null,
    approvals: {},
    landLock: null,
    jobs: [],
    cost: { status: "available", amount: 12.5, currency: "USD", coverage: { attributedFeatures: 2, note: "joined" } },
  });
  assert.equal(attributed.health.cost.status, "available");
  assert.equal(attributed.health.cost.amount, 12.5);
  assert.equal(attributed.health.cost.currency, "USD");
  assert.equal(attributed.health.cost.coverage.attributedFeatures, 2);

  assert.equal(missing.intake.available, false);
  assert.match(missing.intake.note, /board rows could not be read/i);
  assert.deepEqual(missing.intake.rows, []);
  assert.equal(missing.empty, true);
});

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

      // The first-class orchestrator summary mirrors the journal for the card.
      assert.deepEqual(res.orchestrator, {
        status: "running",
        paused: false,
        reason: null,
        detail: null,
        since: null,
        activeCount: 2,
        queuedCount: 2,
        nextFeature: "F-101",
      });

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

      // Local feedback controls are offered; allocation controls stay off until
      // the autonomy flag is enabled (no .agents/orchestrator.json here).
      assert.ok(res.controls.filter((control) => control.key.startsWith("feedback-")).every((control) => control.available));
      const pause = res.controls.find((control) => control.key === "orchestrator-pause");
      assert.equal(pause?.available, false);
      assert.match(pause?.reason ?? "", /autonomy is off/i);
      const run = res.controls.find((control) => control.key === "orchestrator-run");
      assert.equal(run?.available, false);
      assert.match(run?.reason ?? "", /autonomy is off/i);
      /* F-180: a dev server hot-reloads, so a production restart is offered as a
       * visible-but-unavailable control rather than hidden. */
      const restart = res.controls.find((control) => control.key === "service-restart");
      assert.ok(restart);
      assert.equal(restart?.available, false);
      assert.match(restart?.reason ?? "", /production build/i);
      assert.equal(res.enabled, false);
      assert.equal(res.runner.status, "stopped");
      assert.equal(res.budget.configured, false);
      assert.equal(res.nextReason, "P2 · ready");
    },
  );
});

test("F-157: a live one-shot runner lock is reported as the run-loop running", async () => {
  await withTempRoot(
    {
      ".agents/orchestrator.json": { enabled: true },
      ".serve/orchestrator/runner.json": {
        pid: process.pid,
        start: null,
        bootId: null,
        startedAt: Date.now() - 5_000,
        log: ".serve/orchestrator/runner.log",
        cmd: "node scripts/orchestrator.js run",
      },
    },
    async () => {
      env.NODE_ENV = "development";
      delete env.VERCEL;

      const res = await readAgentLoop();
      const lanes = byLane(res.lanes);
      assert.equal(lanes["run-loop"].status, "running");
      assert.match(lanes["run-loop"].detail ?? "", /one-shot runner active/i);
      assert.match(lanes["run-loop"].detail ?? "", /runner\.log/);
      assert.equal(res.runner.status, "advancing");
      assert.match(res.runner.detail ?? "", /one-shot runner active/i);

      const run = res.controls.find((control) => control.key === "orchestrator-run");
      assert.equal(run?.available, false);
      assert.match(run?.reason ?? "", /already active/i);
    },
  );
});

test("F-157: an exited one-shot runner reports idle, not a phantom running lane", async () => {
  await withTempRoot(
    {
      ".agents/orchestrator.json": { enabled: true },
      ".serve/orchestrator/runner.json": {
        pid: 2 ** 30,
        start: null,
        bootId: null,
        startedAt: Date.now() - 5_000,
        log: ".serve/orchestrator/runner.log",
        cmd: "node scripts/orchestrator.js run",
      },
    },
    async () => {
      env.NODE_ENV = "development";
      delete env.VERCEL;

      const res = await readAgentLoop();
      const lanes = byLane(res.lanes);
      assert.equal(lanes["run-loop"].status, "idle");
      assert.match(lanes["run-loop"].detail ?? "", /exited/i);
      assert.equal(res.runner.status, "idle");
      assert.match(res.runner.detail ?? "", /exited/i);

      const run = res.controls.find((control) => control.key === "orchestrator-run");
      assert.equal(run?.available, true);
    },
  );
});

test("F-399 factory: the reader wires the journal, events, pause, and a stale lander lease", async () => {
  const now = Date.now();
  await withTempRoot(
    {
      ".serve/orchestrator/state.json": {
        paused: { reason: "red_main", detail: "main is red", at: now - 60_000 },
        jobs: {
          "F-301-design": { feature: "F-301", phase: "design", state: "ready", risk: "high" },
          "F-302-implement": {
            feature: "F-302",
            phase: "implement",
            state: "running",
            worker: "builder",
            enqueuedAt: now - 120_000,
          },
          "F-304-implement": { feature: "F-304", phase: "implement", state: "failed", reason: "gate red" },
        },
      },
      ".serve/orchestrator/events.jsonl":
        [
          { ts: now - 2 * DAY, type: "enqueue", id: "F-300", phase: "implement" },
          { ts: now - DAY, type: "transition", id: "F-300", from: "ready", to: "done" },
          { ts: now - 3 * DAY, type: "enqueue", id: "F-301", phase: "design" },
          { ts: now - 12 * 60 * 60 * 1000, type: "transition", id: "F-301", to: "retry_wait" },
          { ts: now - 60 * 60 * 1000, type: "transition", id: "F-301", to: "failed" },
        ]
          .map((event) => JSON.stringify(event))
          .join("\n") + "\n",
      ".serve/orchestrator/land.lock/holder.json": { feature: "F-303", pid: 0, heartbeatAt: now - 1000 },
    },
    async () => {
      env.NODE_ENV = "development";
      delete env.VERCEL;

      const res = await readAgentLoop();
      assert.deepEqual(res.factory.stations.map((station) => station.key), [...FACTORY_STATIONS]);
      assert.deepEqual(byStation(res.factory), {
        intake: [],
        design: ["F-301"],
        implement: ["F-302", "F-304"],
        verify: [],
        land: [],
        deploy: [],
      });
      const running = res.factory.stations.find((station) => station.key === "implement")?.items[0];
      assert.equal(running?.running, true);
      assert.equal(running?.worker, "builder");
      assert.ok((running?.elapsedMs ?? 0) >= 120_000);

      assert.deepEqual(
        res.factory.attention.map((item) => item.kind).sort(),
        ["approval_required", "failed", "lander_stale", "paused"],
      );
      assert.ok(res.factory.attention.some((item) => item.kind === "approval_required" && item.feature === "F-301"));
      assert.ok(res.factory.attention.some((item) => item.kind === "lander_stale" && item.feature === "F-303"));

      assert.equal(res.factory.health.window, "7d");
      assert.equal(res.factory.health.sampleSize, 1);
      assert.equal(res.factory.health.throughput, 1);
      assert.equal(res.factory.health.medianCycleMs, DAY);
      assert.equal(res.factory.health.retries, 1);
      assert.equal(res.factory.health.failures, 1);
      assert.equal(res.factory.health.cost.status, "unavailable");
      assert.equal(res.factory.intake.available, false);
    },
  );
});

test("F-399 factory: missing event history is unavailable, not zero", async () => {
  await withTempRoot(
    {
      ".serve/orchestrator/state.json": {
        jobs: { "F-311-implement": { feature: "F-311", phase: "implement", state: "queued" } },
      },
    },
    async () => {
      env.NODE_ENV = "development";
      delete env.VERCEL;

      const res = await readAgentLoop();
      assert.equal(res.factory.health.sampleSize, null);
      assert.equal(res.factory.health.throughput, null);
      assert.equal(res.factory.health.retries, null);
      assert.equal(res.factory.health.failures, null);
      assert.equal(res.factory.health.cost.status, "unavailable");
      assert.equal(res.factory.empty, false);
    },
  );
});

test("F-399: deployed guard returns an explicit limitation and no local controls", async () => {
  await withTempRoot({}, async () => {
    env.NODE_ENV = "production";
    delete env.VERCEL;
    delete env.BOARD_CONSOLE_LOCAL;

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
    assert.deepEqual(res.factory.stations.map((station) => station.key), [...FACTORY_STATIONS]);
    assert.equal(res.factory.health.sampleSize, null);
    assert.equal(res.factory.health.cost.status, "unavailable");
    assert.match(res.factory.intake.note, /not available/i);
    assert.deepEqual(res.orchestrator, {
      status: "unknown",
      paused: false,
      reason: null,
      detail: null,
      since: null,
      activeCount: 0,
      queuedCount: 0,
      nextFeature: null,
    });
  });
});

test("F-136: BOARD_CONSOLE_LOCAL lets a production local console read telemetry", async () => {
  await withTempRoot(
    { ".agents/qa-runs/nightly/latest.json": NIGHTLY_FAIL },
    async () => {
      env.NODE_ENV = "production";
      env.BOARD_CONSOLE_LOCAL = "1";
      delete env.VERCEL;

      const res = await readAgentLoop();
      assert.equal(res.environment, "development");
      assert.equal(res.localArtifactsAvailable, true);
      assert.equal(res.limitation, null);
      assert.equal(byLane(res.lanes).nightly.lastResult, "fail");
    },
  );
});

test("F-399: VERCEL degrades even when NODE_ENV=development", async () => {
  await withTempRoot({ ".agents/qa-runs/nightly/latest.json": NIGHTLY_FAIL }, async () => {
    env.NODE_ENV = "development";
    env.VERCEL = "1";
    env.BOARD_CONSOLE_LOCAL = "1";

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
        paused: {
          reason: "operator",
          detail: "Paused from the superadmin Agent loop tab",
          at: 1767225600000,
        },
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

      // The card's summary names the operator pause, not just the lane.
      assert.equal(res.orchestrator.status, "paused");
      assert.equal(res.orchestrator.paused, true);
      assert.equal(res.orchestrator.reason, "operator");
      assert.equal(res.orchestrator.detail, "Paused from the superadmin Agent loop tab");
      assert.equal(res.orchestrator.since, "2026-01-01T00:00:00.000Z");
      assert.equal(res.orchestrator.activeCount, 2);
      assert.equal(res.orchestrator.queuedCount, 2);
      assert.equal(res.orchestrator.nextFeature, "F-101");
    },
  );
});

test("F-138 factory: eligible board rows fill Intake; queued rows come first, journaled/archived/frozen rows are excluded", () => {
  const now = FACTORY_NOW;
  const rows = [
    { id: "F-401", task: "open row", priority: "P1", kind: "open", epic: "console-loop" },
    { id: "F-402", task: "journaled row", priority: "P1", kind: "queued", epic: "console-loop" },
    { id: "F-403", task: "queued row", priority: "P2", kind: "queued", epic: "console-loop" },
    { id: "F-404", task: "in progress row", priority: "?", kind: "inprogress", epic: "console-loop" },
    { id: "F-405", task: "archived row", priority: "P2", kind: "archive", epic: "console-loop" },
    { id: "F-406", task: "frozen row", priority: "P3", kind: "frozen", epic: "console-loop" },
    { id: "F-407", task: "second queued row", priority: "P3", kind: "queued", epic: "console-loop" },
  ];
  const factory = buildFactoryView({
    now,
    events: [],
    pause: null,
    approvals: {},
    landLock: null,
    jobs: [{ feature: "F-402", phase: "design", state: "queued" }],
    rows,
  });

  assert.equal(factory.intake.available, true);
  assert.deepEqual(factory.intake.rows.map((row) => row.id), ["F-403", "F-407", "F-401", "F-404"]);
  assert.deepEqual(byStation(factory).intake, ["F-403", "F-407", "F-401", "F-404"]);

  const intakeItems = factory.stations.find((station) => station.key === "intake")?.items ?? [];
  const queued = intakeItems[0];
  assert.equal(queued?.phase, "intake");
  assert.equal(queued?.boardKind, "queued");
  assert.equal(queued?.boardPriority, "P2");
  assert.equal(queued?.task, "queued row");
  const open = intakeItems.find((item) => item.feature === "F-401");
  assert.equal(open?.boardKind, "open");
  assert.equal(open?.boardPriority, "P1");
  assert.equal(open?.task, "open row");
  assert.equal(factory.empty, false);

  // Undefined rows mean the board could not be read — unavailable, not empty.
  const unavailable = buildFactoryView({ now, events: [], pause: null, approvals: {}, landLock: null, jobs: [] });
  assert.equal(unavailable.intake.available, false);
  assert.deepEqual(unavailable.intake.rows, []);
});

test("F-138: autonomy enablement drives runner, controls, and the budget card", async () => {
  await withTempRoot(
    {
      ".agents/orchestrator.json": { enabled: true, budget: { perRunUsd: 2.5, monthlyUsd: 40 } },
      ".serve/run-loop.pid": { pid: process.pid, name: "run-loop", cmd: "agent-harness run" },
    },
    async () => {
      env.NODE_ENV = "development";
      delete env.VERCEL;

      const res = await readAgentLoop();
      assert.equal(res.enabled, true);
      assert.equal(res.runner.status, "advancing");
      assert.equal(res.controls.find((control) => control.key === "orchestrator-pause")?.available, true);
      const run = res.controls.find((control) => control.key === "orchestrator-run");
      assert.equal(run?.available, false);
      assert.match(run?.reason ?? "", /already active/i);
      assert.equal(res.budget.configured, true);
      assert.equal(res.budget.perRunUsd, 2.5);
      assert.equal(res.budget.monthlyUsd, 40);
    },
  );

  // Enabled but no runner process: the queue is idle, so "Start runner" is the
  // only way forward and must be offered.
  await withTempRoot({ ".agents/orchestrator.json": { enabled: true } }, async () => {
    env.NODE_ENV = "development";
    delete env.VERCEL;

    const res = await readAgentLoop();
    assert.equal(res.runner.status, "idle");
    const run = res.controls.find((control) => control.key === "orchestrator-run");
    assert.equal(run?.available, true);
    assert.equal(run?.reason, null);
  });

  await withTempRoot({ ".agents/orchestrator.json": { enabled: false } }, async () => {
    env.NODE_ENV = "development";
    delete env.VERCEL;

    const res = await readAgentLoop();
    assert.equal(res.enabled, false);
    assert.equal(res.runner.status, "stopped");
    const pause = res.controls.find((control) => control.key === "orchestrator-pause");
    assert.equal(pause?.available, false);
    assert.match(pause?.reason ?? "", /autonomy is off/i);
    assert.equal(res.budget.configured, false);
  });
});

/* F-168 — heal view-model + factory origin: heal products must be visible as
 * fix items in the Heal loop and recognisable when their board row reaches
 * dev Intake. Oracle = the fixture heal state / board rows below. */
test("F-168 heal: stages, guards, board match, and ready-for-dev derivation", () => {
  const now = Date.parse("2026-12-12T00:00:00.000Z");
  const view = buildHealView({
    now,
    state: {
      breaker_until: "2026-12-13T00:00:00.000Z",
      red_main: true,
      error_budget_frozen: true,
      consecutive_failures: 2,
      items: [
        {
          id: "heal-gate-3e3fc377", sig8: "3e3fc377", source: "gate", kind: "gate",
          title: "gate process failed", state: "classified", severity: "P2",
          class: "product", risk: "low", playbook: "patch", occurrences: 271,
          first_seen: "2026-12-04T00:00:00.000Z", last_seen: "2026-12-12T00:00:00.000Z",
          attempts: [{ outcome: "reverted" }], error_line: "test:governance failed",
        },
        {
          id: "heal-gate-aaaa1111", sig8: "aaaa1111", source: "gate", kind: "gate",
          title: "gate process failed", state: "classified", severity: "P2",
          class: "product", risk: "low", playbook: "patch", occurrences: 3,
          last_seen: "2026-12-11T00:00:00.000Z", attempts: [],
        },
        {
          id: "heal-gate-bbbb2222", sig8: "bbbb2222", source: "gate", kind: "gate",
          title: "gate process failed", state: "escalated", severity: "P1",
          class: "product", risk: "high", playbook: "patch", occurrences: 9,
          last_seen: "2026-12-10T00:00:00.000Z", attempts: [{ outcome: "failed" }],
        },
        {
          id: "heal-doctor-cccc3333", sig8: "cccc3333", source: "doctor", kind: "doctor",
          title: "doctor readiness failed", state: "closed", severity: "P2",
          class: "product", risk: "low", playbook: "patch", occurrences: 1,
          last_seen: "2026-12-01T00:00:00.000Z", attempts: 2,
        },
      ],
    },
    latest: { generated_at: "2026-12-12T01:00:00.000Z" },
    policy: { kill_switch: true },
    rows: [
      { id: "F-096", task: "[heal:gate:3e3fc377] [gate] gate process failed (product/T1)", priority: "P2", kind: "open", epic: "?", evidence: "recurrence of heal-gate-3e3fc377" },
      { id: "F-101", task: "human-written feature", priority: "P2", kind: "open", epic: "?", evidence: "" },
    ],
    journaled: new Set<string>(),
  });

  assert.equal(view.available, true);
  assert.equal(view.killSwitch, true);
  assert.equal(view.breakerUntil, "2026-12-13T00:00:00.000Z");
  assert.equal(view.redMain, true);
  assert.equal(view.errorBudgetFrozen, true);
  assert.equal(view.consecutiveFailures, 2);
  assert.equal(view.openCount, 3);
  assert.equal(view.blockedCount, 1);
  assert.equal(view.classifiedCount, 2);
  assert.equal(view.closedCount, 1);
  assert.equal(view.readyCount, 1);

  const ready = view.items.find((item) => item.id === "heal-gate-3e3fc377");
  assert.equal(ready?.stage, "classified");
  assert.equal(ready?.boardFeature, "F-096");
  assert.equal(ready?.readyForDev, true);
  assert.equal(ready?.awaitingBoardRow, false);
  assert.equal(ready?.attempts, 1);
  assert.equal(ready?.lastAttempt, "reverted");

  const awaiting = view.items.find((item) => item.id === "heal-gate-aaaa1111");
  assert.equal(awaiting?.boardFeature, null);
  assert.equal(awaiting?.readyForDev, false);
  assert.equal(awaiting?.awaitingBoardRow, true);

  const blocked = view.items.find((item) => item.id === "heal-gate-bbbb2222");
  assert.equal(blocked?.stage, "blocked");

  const closed = view.items.find((item) => item.id === "heal-doctor-cccc3333");
  assert.equal(closed?.stage, "closed");
  assert.equal(closed?.attempts, 2);

  // Ready items lead the list so the Heal tab opens on the dev handoff queue.
  assert.equal(view.items[0]?.id, "heal-gate-3e3fc377");
});

test("F-168 heal: a journaled board row is inside dev, never ready again; missing state is unavailable", () => {
  const now = Date.parse("2026-12-12T00:00:00.000Z");
  const journaledView = buildHealView({
    now,
    state: {
      items: [
        { id: "heal-gate-3e3fc377", sig8: "3e3fc377", source: "gate", title: "gate failed", state: "classified", class: "product", last_seen: "2026-12-12T00:00:00.000Z", attempts: [] },
      ],
    },
    latest: null,
    policy: null,
    rows: [{ id: "F-096", task: "[heal:gate:3e3fc377] gate failed", priority: "P2", kind: "queued", epic: "?", evidence: "" }],
    journaled: new Set(["F-096"]),
  });
  assert.equal(journaledView.items[0]?.readyForDev, false);
  assert.equal(journaledView.readyCount, 0);

  const empty = buildHealView({ now, state: null, latest: null, policy: null });
  assert.equal(empty.available, false);
  assert.deepEqual(empty.items, []);
});

test("F-168 origin: heal/feedback markers in task or evidence tag the row; plain rows stay board", () => {
  assert.deepEqual(factoryOriginOf({ task: "[heal:gate:3e3fc377] [gate] gate failed", evidence: "" }), { origin: "heal", healId: "heal-gate-3e3fc377" });
  assert.equal(factoryOriginOf({ task: "CI failed", evidence: "evidence: fb-ci-1234 · [feedback:ci:32587171]" }).origin, "feedback");
  assert.equal(factoryOriginOf({ task: "ordinary feature work", evidence: "recurrence of heal-gate-9a05674a" }).origin, "heal");
  assert.deepEqual(factoryOriginOf({ task: "ordinary feature work", evidence: "" }), { origin: "board", healId: null });
});

test("F-168 factory: intake items carry heal origin from their board row", () => {
  const factory = buildFactoryView({
    now: Date.parse("2026-12-12T00:00:00.000Z"),
    jobs: [],
    events: [],
    pause: null,
    approvals: {},
    landLock: null,
    rows: [
      { id: "F-096", task: "[heal:gate:3e3fc377] [gate] gate process failed", priority: "P2", kind: "open", epic: "?", evidence: "recurrence of heal-gate-3e3fc377" },
      { id: "F-101", task: "human-written feature", priority: "P1", kind: "queued", epic: "?", evidence: "" },
    ],
  });
  const intake = factory.stations.find((station) => station.key === "intake")?.items ?? [];
  const healItem = intake.find((item) => item.feature === "F-096");
  assert.equal(healItem?.origin, "heal");
  assert.equal(healItem?.healId, "heal-gate-3e3fc377");
  assert.equal(intake.find((item) => item.feature === "F-101")?.origin, "board");
});

/* F-169 — post-F-168 review fixes: preserve origin on journaled factory items,
 * keep human `[heal]` topic rows as board, stage detected/reopened as classified,
 * extract real heal-act ok/verification outcomes, and honor explicit board_row. */
test("F-169 origin: human `[heal]` topic prefix stays board; journaled factory items keep heal origin", () => {
  assert.deepEqual(factoryOriginOf({ task: "[heal] dispatch defects found live", evidence: "" }), {
    origin: "board",
    healId: null,
  });
  assert.deepEqual(factoryOriginOf({ task: "[heal:gate:3e3fc377] gate failed", evidence: "" }), {
    origin: "heal",
    healId: "heal-gate-3e3fc377",
  });

  const factory = buildFactoryView({
    now: Date.parse("2026-12-12T00:00:00.000Z"),
    jobs: [
      { feature: "F-096", phase: "implement", state: "running", worker: "builder", enqueuedAt: Date.parse("2026-12-11T23:55:00.000Z") },
      { feature: "F-132", phase: "design", state: "queued" },
      { feature: "F-130", phase: "verify", state: "queued" },
    ],
    events: [],
    pause: null,
    approvals: {},
    landLock: null,
    rows: [
      { id: "F-096", task: "[heal:gate:3e3fc377] gate failed", priority: "P2", kind: "inprogress", epic: "?", evidence: "" },
      { id: "F-132", task: "[feedback:ci:32587171] CI failed", priority: "P2", kind: "inprogress", epic: "?", evidence: "" },
      { id: "F-130", task: "[heal] dispatch defects found live", priority: "P2", kind: "inprogress", epic: "?", evidence: "" },
    ],
  });

  const impl = factory.stations.find((station) => station.key === "implement")?.items[0];
  assert.equal(impl?.feature, "F-096");
  assert.equal(impl?.origin, "heal");
  assert.equal(impl?.healId, "heal-gate-3e3fc377");

  const design = factory.stations.find((station) => station.key === "design")?.items[0];
  assert.equal(design?.feature, "F-132");
  assert.equal(design?.origin, "feedback");

  const verify = factory.stations.find((station) => station.key === "verify")?.items[0];
  assert.equal(verify?.feature, "F-130");
  assert.equal(verify?.origin, "board");
  assert.equal(verify?.healId, null);
});

test("F-169 heal: detected/reopened stay classified; real attempt ok/verification and explicit board_row surface", () => {
  const now = Date.parse("2026-12-12T00:00:00.000Z");
  const view = buildHealView({
    now,
    state: {
      items: [
        {
          id: "heal-ci-3e7e8877",
          sig8: "3e7e8877",
          source: "ci",
          title: "CI failed: Static + unit gates",
          state: "verified",
          class: "product",
          last_seen: "2026-12-09T20:13:10.141Z",
          attempts: [
            { ok: true, reason: "isolated worktree prepared" },
            { ok: true, reason: "exit 0", verification: { ok: true } },
          ],
        },
        {
          id: "heal-gate-11223344",
          sig8: "11223344",
          source: "gate",
          title: "gate reopened",
          state: "reopened",
          class: "product",
          board_row: "F-200",
          last_seen: "2026-12-12T00:00:00.000Z",
          attempts: [{ ok: false, reason: "gate still red", verification: { ok: false } }],
        },
        {
          id: "heal-gate-55667788",
          sig8: "55667788",
          source: "gate",
          title: "newly detected",
          state: "detected",
          class: "product",
          last_seen: "2026-12-11T00:00:00.000Z",
          attempts: [],
        },
      ],
    },
    latest: null,
    policy: null,
    rows: [
      { id: "F-200", task: "explicitly linked row without heal text", priority: "P2", kind: "open", epic: "?", evidence: "" },
    ],
    journaled: new Set<string>(),
  });

  const verified = view.items.find((item) => item.id === "heal-ci-3e7e8877");
  assert.equal(verified?.stage, "attempting");
  assert.equal(verified?.state, "verified");
  assert.equal(verified?.attempts, 2);
  assert.equal(verified?.lastAttempt, "verified");

  const reopened = view.items.find((item) => item.id === "heal-gate-11223344");
  assert.equal(reopened?.stage, "classified");
  assert.equal(reopened?.boardFeature, "F-200");
  assert.equal(reopened?.readyForDev, true);
  assert.equal(reopened?.lastAttempt, "verify failed");

  const detected = view.items.find((item) => item.id === "heal-gate-55667788");
  assert.equal(detected?.stage, "classified");
  assert.equal(detected?.awaitingBoardRow, true);
});

test("F-173 snapshot: wires heal policy mode/sources, artifact checklist, operations, and devStatus", async () => {
  const nowIso = new Date().toISOString();
  await withTempRoot({
    ".agents/heal.json": { mode: "observe", sources: ["nightly", "gate", "doctor", "drift", "ci", "uat"], kill_switch: true },
    ".agents/features/f-173-ui/plan.md": "# Plan",
    ".agents/qa-runs/heal/state.json": { items: [{ id: "heal-gate-1234abcd", sig8: "1234abcd", source: "gate", title: "broken gate", state: "classified", class: "product", last_seen: nowIso }] },
    ".serve/orchestrator/state.json": { jobs: { "F-173-design": { id: "F-173-design", feature: "F-173", phase: "design", state: "running", worker: "design", steps: ["intent", "plan"], step: 1 } } },
  }, async () => {
    env.NODE_ENV = "development";
    delete env.VERCEL;
    const res = await readAgentLoop(process.cwd(), { rows: [{ id: "F-173", task: "[heal:gate:1234abcd] broken gate", priority: "P1", kind: "inprogress", epic: "console-loop" }] });
    assert.equal(res.heal.mode, "observe");
    assert.equal(res.heal.guards?.killSwitch, true);
    assert.equal(res.heal.sources?.length, 6);
    assert.equal(res.heal.items[0]?.devStatus?.station, "design");
    assert.equal(res.heal.handoffQueue?.[0]?.id, "heal-gate-1234abcd");
    const designItem = res.factory.stations.find((s) => s.key === "design")?.items[0];
    assert.equal(designItem?.artifacts?.plan, true);
    assert.deepEqual(designItem?.steps, ["intent", "plan"]);
    assert.equal(res.operations.landLock.present, false);
  });
});
