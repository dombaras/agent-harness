"use strict";
/* F-133 — pure factory view model: stations, attention, health, rendering. */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const view = require(path.join(__dirname, "..", "templates", "scripts", "qa", "factory-view"));

const DAY = 24 * 60 * 60 * 1000;
const NOW = 10 * DAY;
const ANSI = /\u001b\[/;

function lanes(model) {
  return Object.fromEntries(model.stations.map((s) => [s.key, s.items]));
}

test("STATIONS is the frozen ordered station list", () => {
  assert.deepEqual(view.STATIONS.slice(), ["intake", "design", "implement", "verify", "land", "deploy"]);
  assert.equal(Object.isFrozen(view.STATIONS), true);
  const model = view.buildView({ rows: [], jobs: [], now: NOW });
  assert.deepEqual(model.stations.map((s) => s.key), view.STATIONS.slice());
});

test("an eligible intake row without a job lands in the intake lane once", () => {
  const model = view.buildView({ rows: [{ id: "F-1", section: "todo", status: "todo" }], jobs: [], now: NOW });
  const intake = lanes(model).intake;
  assert.equal(intake.length, 1);
  assert.equal(intake[0].phase, "intake");
  assert.equal(intake[0].running, false);
  assert.equal(intake[0].queued, false);
  assert.equal(intake[0].reason, null);
});

test("a done board row does not produce an intake card", () => {
  const model = view.buildView({ rows: [{ id: "F-2", section: "todo", status: "done" }], jobs: [], now: NOW });
  assert.equal(lanes(model).intake.length, 0);
});

test("queued vs running flags, worker and elapsed time", () => {
  const running = view.buildView({
    jobs: [{ feature: "F-3", phase: "implement", state: "running", worker: "builder", enqueuedAt: NOW - 5000 }],
    now: NOW,
  });
  const card = lanes(running).implement[0];
  assert.equal(card.running, true);
  assert.equal(card.queued, false);
  assert.equal(card.worker, "builder");
  assert.equal(card.elapsedMs, 5000);

  const queued = view.buildView({ jobs: [{ feature: "F-4", phase: "implement", state: "queued" }], now: NOW });
  assert.equal(lanes(queued).implement[0].queued, true);
  const retry = view.buildView({ jobs: [{ feature: "F-5", phase: "implement", state: "retry_wait" }], now: NOW });
  assert.equal(lanes(retry).implement[0].queued, true);
  assert.equal(lanes(retry).implement[0].reason.code, "retry_wait");
});

test("terminal jobs never appear in a station lane", () => {
  const model = view.buildView({
    jobs: [
      { feature: "F-6", phase: "implement", state: "done" },
      { feature: "F-7", phase: "implement", state: "quarantined" },
      { feature: "F-8", phase: "verify", state: "ready" },
    ],
    now: NOW,
  });
  for (const station of model.stations) {
    for (const item of station.items) {
      assert.ok(item.state !== "done" && item.state !== "quarantined", `${item.feature} is terminal`);
    }
  }
  assert.equal(lanes(model).verify.length, 1);
});

test("approval-required attention clears once the approval is recorded", () => {
  const job = { feature: "F-9", phase: "design", state: "ready", risk: "high" };
  const open = view.buildView({ jobs: [job], now: NOW });
  assert.ok(open.attention.some((a) => a.kind === "approval_required" && a.feature === "F-9"));
  const approved = view.buildView({ jobs: [job], approvals: { "F-9:plan": { by: "operator" } }, now: NOW });
  assert.equal(approved.attention.some((a) => a.kind === "approval_required"), false);
});

test("a scheduler pause is attention", () => {
  const model = view.buildView({ pause: { reason: "provider_funds", detail: "top up" }, now: NOW });
  const hit = model.attention.find((a) => a.kind === "paused");
  assert.ok(hit);
  assert.match(hit.reason, /provider_funds/);
});

test("failed and quarantined jobs are attention", () => {
  const failed = view.buildView({ jobs: [{ feature: "F-10", phase: "implement", state: "failed", reason: "gate red" }], now: NOW });
  assert.ok(failed.attention.some((a) => a.kind === "failed" && a.feature === "F-10" && a.reason === "gate red"));
  const quarantined = view.buildView({ jobs: [{ feature: "F-11", phase: "verify", state: "quarantined" }], now: NOW });
  assert.ok(quarantined.attention.some((a) => a.kind === "quarantined" && a.feature === "F-11"));
});

test("a stale lander lease is attention, a live one is not", () => {
  const stale = view.buildView({ landLock: { feature: "F-12", live: false }, now: NOW });
  assert.ok(stale.attention.some((a) => a.kind === "lander_stale" && a.feature === "F-12"));
  const live = view.buildView({ landLock: { feature: "F-13", live: true }, now: NOW });
  assert.equal(live.attention.some((a) => a.kind === "lander_stale"), false);
});

test("7-day health computes the median cycle time and excludes old completions", () => {
  const events = [
    { type: "enqueue", id: "a", ts: NOW - 6 * DAY },
    { type: "enqueue", id: "b", ts: NOW - 6 * DAY },
    { type: "enqueue", id: "c", ts: NOW - 6 * DAY },
    { type: "enqueue", id: "old", ts: NOW - 8 * DAY },
    { type: "transition", id: "a", to: "done", ts: NOW - 5 * DAY },
    { type: "transition", id: "b", to: "done", ts: NOW - 4 * DAY },
    { type: "transition", id: "c", to: "done", ts: NOW - 3 * DAY },
    { type: "transition", id: "old", to: "done", ts: NOW - 7.5 * DAY },
  ];
  const model = view.buildView({ events, now: NOW });
  assert.equal(model.health.window, "7d");
  assert.equal(model.health.windowMs, 7 * DAY);
  assert.equal(model.health.sampleSize, 3);
  assert.equal(model.health.throughput, 3);
  assert.equal(model.health.medianCycleMs, 2 * DAY);
});

test("retries and failures are counted from transitions in the window", () => {
  const events = [
    { type: "enqueue", id: "x", ts: NOW - DAY },
    { type: "transition", id: "x", to: "retry_wait", ts: NOW - DAY / 2 },
    { type: "transition", id: "y", to: "failed", ts: NOW - DAY / 2 },
    { type: "transition", id: "x", to: "done", ts: NOW - 1000 },
  ];
  const model = view.buildView({ events, now: NOW });
  assert.equal(model.health.retries, 1);
  assert.equal(model.health.failures, 1);
  assert.equal(model.health.throughput, 1);
});

test("cost is unavailable (never zero) unless it was attributed", () => {
  const unavailable = view.buildView({ now: NOW }).health.cost;
  assert.equal(unavailable.status, "unavailable");
  assert.ok(unavailable.coverage);
  assert.equal("amount" in unavailable, false);

  const injected = { status: "available", amount: 12345, currency: "USD", coverage: { sessions: 2 } };
  const available = view.buildView({ cost: injected, now: NOW }).health.cost;
  assert.equal(available.status, "available");
  assert.equal(available.amount, 12345);
  assert.equal(available.currency, "USD");
});

test("empty, partial and error sources render truthfully", () => {
  const empty = view.buildView({ rows: [], jobs: [], now: NOW });
  assert.equal(empty.empty, true);
  const emptyText = view.render(empty, { ansi: false });
  assert.match(emptyText, /intake workflow/i);
  assert.doesNotMatch(emptyText, /healthy/i);

  const partial = view.buildView({ rows: [], jobs: [], sources: { events: "error" }, now: NOW });
  assert.match(view.render(partial, { ansi: false }), /history: unavailable/);

  const error = view.buildView({ rows: [], jobs: [], sources: { board: "error" }, now: NOW });
  const errorText = view.render(error, { ansi: false });
  assert.match(errorText, /board/);
  assert.match(errorText, /retry:/);
  assert.match(errorText, /stale/i);
  assert.doesNotMatch(errorText, ANSI);
});

test("deployed factory view copy is byte-identical to the template", () => {
  const root = path.resolve(__dirname, "..");
  const a = fs.readFileSync(path.join(root, "templates/scripts/qa/factory-view.js"), "utf8");
  const b = fs.readFileSync(path.join(root, "scripts/qa/factory-view.js"), "utf8");
  assert.equal(a, b);
});
