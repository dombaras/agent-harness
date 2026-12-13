// test-wiring-waived: executed by services/board package.json "test" (tsx --test src/lib/*.test.ts)
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildFactoryView,
  selectCurrentJobs,
  type FactoryJob,
  type FactoryView,
} from "./agent-loop-factory";

/** F-178 — a running, failed, or queued row states its condition and safe action. */

const NOW = Date.parse("2026-12-13T19:40:00.000Z");

function viewWith(jobs: FactoryJob[]): FactoryView {
  return buildFactoryView({
    now: NOW,
    jobs,
    events: [],
    pause: null,
    approvals: {},
    landLock: null,
    rows: [],
  });
}

function itemFor(view: FactoryView, feature: string) {
  const item = view.stations.flatMap((station) => station.items).find((entry) => entry.feature === feature);
  assert.ok(item, `expected a factory item for ${feature}`);
  return item;
}

test("F-178 stalled: a running job with no journal update for 10min+ is stalled", () => {
  const view = viewWith([
    { feature: "F-397", phase: "implement", state: "running", updatedAt: NOW - 11 * 60 * 1000 },
  ]);
  const item = itemFor(view, "F-397");
  assert.equal(item.running, true);
  assert.equal(item.stalled, true);
  assert.ok(item.stalledForMs !== null && item.stalledForMs >= 10 * 60 * 1000);
  // A stalled running job keeps its reason null; the UI supplies the wording.
  assert.equal(item.reason, null);
});

test("F-178 stalled: a running job updated 2min ago is not stalled", () => {
  const view = viewWith([
    { feature: "F-401", phase: "implement", state: "running", updatedAt: NOW - 2 * 60 * 1000 },
  ]);
  const item = itemFor(view, "F-401");
  assert.equal(item.stalled, false);
  assert.ok(item.stalledForMs !== null && item.stalledForMs < 10 * 60 * 1000);
});

test("F-178 stalled: a running job with no updatedAt is never stalled", () => {
  const view = viewWith([{ feature: "F-402", phase: "implement", state: "running" }]);
  const item = itemFor(view, "F-402");
  assert.equal(item.stalled, false);
  assert.equal(item.stalledForMs, null);
});

test("F-178 retryable: only a failed design job is retryable", () => {
  const view = viewWith([
    { feature: "F-398", phase: "design", state: "failed", reason: "quota/funds failure" },
    { feature: "F-399", phase: "implement", state: "failed", reason: "gate red" },
  ]);
  assert.equal(itemFor(view, "F-398").retryable, true);
  assert.equal(itemFor(view, "F-399").retryable, false);
});

test("F-178 startable: only a queued job is startable", () => {
  const view = viewWith([
    { feature: "F-371", phase: "design", state: "queued" },
    { feature: "F-371b", phase: "design", state: "running", updatedAt: NOW },
  ]);
  assert.equal(itemFor(view, "F-371").startable, true);
  assert.equal(itemFor(view, "F-371b").startable, false);
});

/** F-176 — one run row per feature; the journal keeps one job per phase. */

test("F-176 selectCurrentJobs keeps only the job furthest along a feature's track", () => {
  const jobs: FactoryJob[] = [
    { feature: "F-397", phase: "design", state: "done", updatedAt: 1 },
    { feature: "F-397", phase: "implement", state: "ready", updatedAt: 2 },
    { feature: "F-397", phase: "verify", state: "failed", updatedAt: 3 },
  ];

  const current = selectCurrentJobs(jobs);
  assert.equal(current.length, 1);
  assert.equal(current[0].id ?? current[0].phase, "verify");
});

test("F-176 selectCurrentJobs breaks a same-station tie with the latest updatedAt", () => {
  const jobs: FactoryJob[] = [
    { feature: "F-1", phase: "implement", state: "failed", updatedAt: 10 },
    { feature: "F-1", phase: "implement", state: "running", updatedAt: 20 },
  ];

  const current = selectCurrentJobs(jobs);
  assert.equal(current.length, 1);
  assert.equal(current[0].state, "running");
});

test("F-176 selectCurrentJobs keeps the first job when a same-station tie has no timestamps", () => {
  const jobs: FactoryJob[] = [
    { feature: "F-1", phase: "verify", state: "failed" },
    { feature: "F-1", phase: "verify", state: "queued" },
  ];

  assert.equal(selectCurrentJobs(jobs).length, 1);
});

test("F-176 selectCurrentJobs leaves feature-less jobs untouched and dedupes per feature", () => {
  const jobs: FactoryJob[] = [
    { phase: "verify", state: "running" },
    { feature: "F-2", phase: "design", state: "done" },
    { feature: "F-2", phase: "implement", state: "ready" },
    { feature: "f-3", phase: "verify", state: "failed" },
  ];

  const current = selectCurrentJobs(jobs);
  const features = current.map((job) => (job.feature ?? "").toLowerCase());
  assert.equal(current.length, 3);
  assert.equal(features.filter((feature) => feature === "f-2").length, 1);
  assert.ok(current.some((job) => !job.feature));
});
