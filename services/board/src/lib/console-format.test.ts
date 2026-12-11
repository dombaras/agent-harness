// test-wiring-waived: executed by services/board package.json "test" (tsx --test src/lib/*.test.ts)
import assert from "node:assert/strict";
import { test } from "node:test";
import { formatCostAmount, formatDateTime, formatDuration, formatElapsed } from "./console-format";

test("formatDateTime returns null for missing or invalid values", () => {
  assert.equal(formatDateTime(undefined), null);
  assert.equal(formatDateTime(null), null);
  assert.equal(formatDateTime(""), null);
  assert.equal(formatDateTime("not-a-date"), null);
});

test("formatDateTime formats a valid ISO timestamp", () => {
  const formatted = formatDateTime("2026-12-11T09:05:00.000Z");
  assert.equal(typeof formatted, "string");
  assert.ok(formatted && formatted.length > 0);
  assert.match(formatted!, /2026/);
});

test("formatDuration covers ms, seconds and minutes", () => {
  assert.equal(formatDuration(undefined), null);
  assert.equal(formatDuration(-1), null);
  assert.equal(formatDuration(250), "250 ms");
  assert.equal(formatDuration(4_400), "4s");
  assert.equal(formatDuration(65_000), "1m 5s");
});

test("formatElapsed rolls units up to days", () => {
  assert.equal(formatElapsed(0), "0s");
  assert.equal(formatElapsed(59_000), "59s");
  assert.equal(formatElapsed(120_000), "2m");
  assert.equal(formatElapsed(3 * 3_600_000), "3h");
  assert.equal(formatElapsed(72 * 3_600_000), "3d");
});

test("formatCostAmount keeps a literal fallback for unknown currencies", () => {
  assert.match(formatCostAmount(12.5, "USD"), /\$12\.50/);
  assert.equal(formatCostAmount(12.5, "NOT-A-CURRENCY"), "12.5 NOT-A-CURRENCY");
});
