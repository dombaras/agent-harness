// test-wiring-waived: executed by services/board package.json "test" (tsx --test src/lib/*.test.ts)
import assert from "node:assert/strict";
import { test } from "node:test";
import type {
  FactoryAttention,
  FactoryBoardRow,
  FactoryIntake,
  FactoryItem,
  FactoryStation,
} from "./agent-loop-factory";
import {
  buildIntakeEntries,
  buildStageTrack,
  deriveNeedsYou,
  LOOP_STAGES,
  pickRunningItem,
  selectNextUp,
  stageIndex,
} from "./agent-loop-view-model";

function makeItem(overrides: Partial<FactoryItem> = {}): FactoryItem {
  return {
    feature: "F-1",
    phase: "implement",
    state: "running",
    worker: null,
    running: true,
    queued: false,
    stalled: false,
    stalledForMs: null,
    retryable: false,
    startable: false,
    elapsedMs: 60_000,
    reason: null,
    origin: "board",
    healId: null,
    jobId: null,
    priority: null,
    risk: null,
    steps: null,
    step: null,
    attempts: 0,
    retryBudget: null,
    branch: null,
    worktree: null,
    owned: [],
    contracts: [],
    dependsOn: [],
    gate: null,
    landedSha: null,
    deploy: null,
    enqueuedAt: null,
    updatedAt: null,
    history: [],
    artifacts: null,
    ...overrides,
  };
}

function makeIntake(rows: FactoryBoardRow[]): FactoryIntake {
  return { available: true, note: "", rows };
}

function makeStation(items: FactoryItem[]): FactoryStation {
  return { key: "intake", label: "Intake", items };
}

function row(overrides: Partial<FactoryBoardRow> = {}): FactoryBoardRow {
  return { id: "F-10", task: "Board row", priority: "P2", kind: "open", epic: "", ...overrides };
}

test("stageIndex maps phases and landing states onto the five-stage track", () => {
  assert.deepEqual([...LOOP_STAGES], ["design", "implement", "verify", "land", "deploy"]);
  assert.equal(stageIndex({ phase: "prep", state: "queued" }), 0);
  assert.equal(stageIndex({ phase: "design", state: "running" }), 0);
  assert.equal(stageIndex({ phase: "implement", state: "running" }), 1);
  assert.equal(stageIndex({ phase: "verify", state: "running" }), 2);
  assert.equal(stageIndex({ phase: "land", state: "running" }), 3);
  assert.equal(stageIndex({ phase: "deploy", state: "running" }), 4);
  assert.equal(stageIndex({ phase: "verify", state: "landing" }), 3);
  assert.equal(stageIndex({ phase: "verify", state: "landed" }), 4);
  assert.equal(stageIndex({ phase: "deploy", state: "deployed" }), 4);
});

test("stageIndex returns null for intake or unrecognised stages", () => {
  assert.equal(stageIndex({ phase: "intake", state: "open" }), null);
  assert.equal(stageIndex({ phase: "unknown", state: "queued" }), null);
});

test("buildStageTrack marks earlier segments done, the current one current, and the rest pending", () => {
  const track = buildStageTrack({ phase: "verify", state: "running" });
  assert.deepEqual(
    track.map((segment) => segment.state),
    ["done", "done", "current", "pending", "pending"],
  );
  assert.deepEqual(
    track.map((segment) => segment.key),
    [...LOOP_STAGES],
  );
});

test("buildStageTrack keeps an unknown stage all-pending instead of inventing progress", () => {
  const track = buildStageTrack({ phase: "intake", state: "open" });
  assert.ok(track.every((segment) => segment.state === "pending"));
});

test("deriveNeedsYou caps at three rows, prioritises human decisions, and counts the overflow", () => {
  const attention: FactoryAttention[] = [
    { kind: "failed", feature: "F-2", reason: "boom" },
    { kind: "quarantined", feature: "F-3", reason: "hold" },
    { kind: "approval_required", feature: "F-1", reason: "plan" },
    { kind: "lander_stale", feature: "F-4", reason: "lock" },
    { kind: "paused", feature: null, reason: "paused" },
  ];

  const view = deriveNeedsYou(attention);
  assert.deepEqual(
    view.rows.map((entry) => entry.kind),
    ["approval_required", "failed", "paused"],
  );
  assert.equal(view.hiddenCount, 2);
  assert.equal(deriveNeedsYou(attention, 1).rows.length, 1);
  assert.equal(deriveNeedsYou([]).rows.length, 0);
  assert.equal(deriveNeedsYou([]).hiddenCount, 0);
});

test("selectNextUp takes the head eligible board row and reports unknown queued age as null", () => {
  const intake = makeIntake([
    row({ id: "F-11", priority: "P1" }),
    row({ id: "F-12", priority: "P2" }),
  ]);
  const next = selectNextUp(intake);
  assert.ok(next);
  assert.equal(next.id, "F-11");
  assert.equal(next.priority, "P1");
  assert.equal(next.elapsedMs, null);
  assert.equal(next.origin, "board");
});

test("selectNextUp falls back to a journaled Intake item when no board row remains", () => {
  const next = selectNextUp(
    makeIntake([]),
    makeStation([makeItem({ feature: "F-20", phase: "intake", priority: "P3", elapsedMs: 90_000 })]),
  );
  assert.ok(next);
  assert.equal(next.id, "F-20");
  assert.equal(next.priority, "P3");
  assert.equal(next.elapsedMs, 90_000);
  assert.equal(selectNextUp(makeIntake([])), null);
});

test("buildIntakeEntries dedupes the row and station view of the same item and keeps provenance", () => {
  const intake = makeIntake([
    row({
      id: "F-30",
      task: "Repair gate",
      evidence: "[heal:gate:3e3fc377]",
    }),
  ]);
  const station = makeStation([
    makeItem({ feature: "F-30", phase: "intake", running: false }),
    makeItem({ feature: "F-31", phase: "intake", running: false, task: "Journaled" }),
  ]);

  const entries = buildIntakeEntries(intake, station);
  assert.equal(entries.length, 2);
  assert.equal(entries[0].id, "F-30");
  assert.equal(entries[0].origin, "heal");
  assert.equal(entries[0].healId, "heal-gate-3e3fc377");
  assert.equal(entries[0].canTake, true);
  assert.equal(entries[1].id, "F-31");
  assert.equal(entries[1].canTake, false);
});

test("F-176 pickRunningItem never names an idle or failed row as running", () => {
  assert.equal(pickRunningItem([makeItem({ feature: "F-1", running: false, state: "failed" })]), null);
  assert.equal(pickRunningItem([]), null);

  const items = [
    makeItem({ feature: "F-1", running: false, state: "failed" }),
    makeItem({ feature: "F-2", running: true, state: "running" }),
    makeItem({ feature: "F-3", running: true, state: "running" }),
  ];
  assert.equal(pickRunningItem(items)?.feature, "F-2");
});
