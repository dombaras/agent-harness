// test-wiring-waived: executed by services/board package.json "test" (tsx --test src/lib/*.test.ts)
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildConsoleQuery,
  itemSupportsView,
  normalizeConsoleItem,
  parseConsoleView,
} from "./console-url";

test("parseConsoleView accepts the four tabs, trims case, and maps the legacy loop alias", () => {
  assert.equal(parseConsoleView("board"), "board");
  assert.equal(parseConsoleView("dev"), "dev");
  assert.equal(parseConsoleView(" HEAL "), "heal");
  assert.equal(parseConsoleView("testing"), "testing");
  assert.equal(parseConsoleView("loop"), "dev");
  assert.equal(parseConsoleView("nope"), undefined);
  assert.equal(parseConsoleView(""), undefined);
  assert.equal(parseConsoleView(null), undefined);
});

test("normalizeConsoleItem trims, caps at 80 characters, and treats blank input as absent", () => {
  assert.equal(normalizeConsoleItem(" F-175 "), "F-175");
  assert.equal(normalizeConsoleItem("heal-gate-3e3fc377"), "heal-gate-3e3fc377");
  assert.equal(normalizeConsoleItem("   "), null);
  assert.equal(normalizeConsoleItem(null), null);
  assert.equal(normalizeConsoleItem(undefined), null);
  assert.equal(normalizeConsoleItem("x".repeat(120))?.length, 80);
});

test("itemSupportsView only allows the two loop views to hold a work item", () => {
  assert.equal(itemSupportsView("dev"), true);
  assert.equal(itemSupportsView("heal"), true);
  assert.equal(itemSupportsView("board"), false);
  assert.equal(itemSupportsView("testing"), false);
});

test("buildConsoleQuery always carries the view and keeps the item only on loop views", () => {
  assert.equal(buildConsoleQuery("dev", "F-175"), "view=dev&item=F-175");
  assert.equal(buildConsoleQuery("heal", "heal-gate-3e3fc377"), "view=heal&item=heal-gate-3e3fc377");
  assert.equal(buildConsoleQuery("dev"), "view=dev");
  assert.equal(buildConsoleQuery("dev", "   "), "view=dev");
  assert.equal(buildConsoleQuery("board", "F-175"), "view=board");
  assert.equal(buildConsoleQuery("testing", "heal-gate-1"), "view=testing");
});
