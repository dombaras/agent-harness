"use strict";
/*
 * store-oracle (F-017): the OpenCode CLI's `stats --json` output is an
 * independent read of the same session store the harness parses directly. These
 * tests pin the normalization, the bounded parity comparison, and the opt-in
 * `provider-stats --verify-oracle` wiring (with a fake CLI, so no live store is
 * required in CI).
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const oracle = require("../scripts/qa/store-oracle.js");
const provider = require("../scripts/qa/provider-stats.js");

const TOKENS = { input: 1000, output: 200, reasoning: 100, cache: { read: 5000, write: 50 } };

function cliDoc(overrides = {}) {
  return {
    range: { from: "2026-11-06", to: "2026-12-06" },
    sessions: 1,
    subagents: 1,
    prompts: 4,
    steps: 10,
    tokens: TOKENS,
    cost: 0,
    tools: { mode: "detail", totals: { calls: 7, succeeded: 6, failed: 1, unfinished: 0 }, usage: [] },
    ...overrides,
  };
}

function session(id, parentId, turns, toolCalls, tokens) {
  return {
    id,
    parentId,
    runtime: "opencode",
    title: id,
    directory: "/tmp/project",
    agent: "build",
    model: "deepseek-v4.1-flash",
    provider: "opencode-go",
    cost: 0,
    tokens,
    turns,
    toolCalls,
    maxIdentical: 0,
    loops: [],
    timeCreated: 1765000000000,
    timeUpdated: 1765000001000,
  };
}

function harnessStats() {
  return {
    sessions: [
      session("p", null, 6, 5, { input: 800, output: 150, reasoning: 80, cacheRead: 4000, cacheWrite: 40 }),
      session("c", "p", 4, 2, { input: 200, output: 50, reasoning: 20, cacheRead: 1000, cacheWrite: 10 }),
    ],
  };
}

function tmpdir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "f017-oracle-"));
}

test("normalizeCliStats maps the CLI full JSON to totals", () => {
  const t = oracle.normalizeCliStats(cliDoc());
  assert.equal(t.sessions, 1);
  assert.equal(t.subagents, 1);
  assert.equal(t.tools.calls, 7);
  assert.equal(t.tokens.input, 1000);
  assert.equal(t.tokens.output, 200);
  assert.equal(t.tokens.reasoning, 100);
  assert.equal(t.tokens.cacheRead, 5000);
  assert.equal(t.tokens.cacheWrite, 50);
});

test("normalizeCliStats derives tool totals from usage rows when totals are absent", () => {
  const t = oracle.normalizeCliStats(
    cliDoc({ tools: { usage: [{ calls: 3, succeeded: 2, failed: 1, unfinished: 0 }, { calls: 4, succeeded: 4, failed: 0, unfinished: 1 }] } })
  );
  assert.deepEqual(t.tools, { calls: 7, succeeded: 6, failed: 1, unfinished: 1 });
});

test("normalizeCliStats rejects output without a sessions total", () => {
  assert.throws(() => oracle.normalizeCliStats({ tools: {} }), /no `sessions` total/);
  assert.throws(() => oracle.normalizeCliStats(null), /not a JSON object/);
});

test("normalizeHarnessStats splits parents/children and sums tools + tokens", () => {
  const t = oracle.normalizeHarnessStats(harnessStats());
  assert.equal(t.sessions, 1);
  assert.equal(t.subagents, 1);
  assert.equal(t.tools.calls, 7);
  assert.deepEqual(
    { input: t.tokens.input, output: t.tokens.output, reasoning: t.tokens.reasoning, cacheRead: t.tokens.cacheRead, cacheWrite: t.tokens.cacheWrite },
    { input: 1000, output: 200, reasoning: 100, cacheRead: 5000, cacheWrite: 50 }
  );
});

test("compareOracle is green when harness and CLI totals agree", () => {
  const result = oracle.compareOracle(oracle.normalizeHarnessStats(harnessStats()), oracle.normalizeCliStats(cliDoc()));
  assert.equal(result.ok, true, JSON.stringify(result.checks.filter((c) => !c.ok)));
});

test("compareOracle names the drifted metric (frozen-V1 shape)", () => {
  const result = oracle.compareOracle(
    oracle.normalizeHarnessStats({ sessions: [session("p", null, 1, 1, { input: 1, output: 1, reasoning: 0, cacheRead: 0, cacheWrite: 0 })] }),
    oracle.normalizeCliStats(cliDoc({ sessions: 266, subagents: 133, tools: { totals: { calls: 26531, succeeded: 25554, failed: 976, unfinished: 1 } } }))
  );
  assert.equal(result.ok, false);
  assert.ok(result.checks.some((c) => c.name === "sessions" && !c.ok));
  assert.ok(result.checks.some((c) => c.name === "toolCalls" && !c.ok));
});

test("compareOracle tolerates a live-store race but --strict-oracle does not", () => {
  const harness = oracle.normalizeHarnessStats(harnessStats());
  const cli = oracle.normalizeCliStats(cliDoc({ tools: { totals: { calls: 10, succeeded: 9, failed: 1, unfinished: 0 } } }));
  assert.equal(oracle.compareOracle(harness, cli).ok, true);
  const strict = oracle.compareOracle(harness, cli, { ratio: 0, absolute: 0 });
  assert.equal(strict.ok, false);
  assert.equal(strict.checks.find((c) => c.name === "toolCalls").delta, -3);
});

test("cliArgs scopes by days or lifetime and the project", () => {
  assert.deepEqual(oracle.cliArgs({ days: 30, project: "." }), ["stats", "--json", "--full", "--days", "30", "--project", "."]);
  assert.deepEqual(oracle.cliArgs({ days: null, project: "." }), ["stats", "--json", "--full", "--all", "--project", "."]);
});

test("readCliStats parses injected output and surfaces a CLI failure", () => {
  const t = oracle.readCliStats({ run: () => JSON.stringify(cliDoc()) });
  assert.equal(t.sessions, 1);
  assert.throws(
    () => oracle.readCliStats({ run: () => { const e = new Error("boom"); e.stderr = "opencode: not found"; throw e; } }),
    /opencode stats --json --full --all --project \.` failed: opencode: not found/
  );
  assert.throws(() => oracle.readCliStats({ run: () => "not json" }), /did not return valid JSON/);
});

test("formatReport prints a red verdict on drift", () => {
  const result = oracle.compareOracle(
    oracle.normalizeHarnessStats(harnessStats()),
    oracle.normalizeCliStats(cliDoc({ sessions: 9 }))
  );
  const text = oracle.formatReport(result);
  assert.match(text, /DRIFT sessions/);
  assert.match(text, /RESULT: red/);
});

test("provider-stats --verify-oracle writes a green oracle block from a fixture + fake CLI", () => {
  const dir = tmpdir();
  const fixture = path.join(dir, "provider.json");
  const bin = path.join(dir, "opencode");
  const stats = {
    schema: provider.SCHEMA,
    meta: { root: dir, runtimes: { opencode: { available: true, sessions: 2 }, agy: { available: false, sessions: 0 } } },
    sessions: harnessStats().sessions,
  };
  fs.writeFileSync(fixture, JSON.stringify(stats), "utf8");
  fs.writeFileSync(bin, `#!/bin/sh\ncat <<'JSON'\n${JSON.stringify(cliDoc())}\nJSON\n`, { mode: 0o755 });

  const res = spawnSync(
    process.execPath,
    [path.join(__dirname, "..", "scripts", "qa", "provider-stats.js"), "--json", "--fixture", fixture, "--verify-oracle", "--opencode", bin, "--runtime", "opencode"],
    { encoding: "utf8" }
  );
  assert.equal(res.status, 0, res.stderr);
  const out = JSON.parse(res.stdout);
  assert.equal(out.oracle.ok, true);
  assert.equal(out.sessions.length, 2);

  fs.writeFileSync(bin, `#!/bin/sh\ncat <<'JSON'\n${JSON.stringify(cliDoc({ sessions: 9 }))}\nJSON\n`, { mode: 0o755 });
  const drift = spawnSync(
    process.execPath,
    [path.join(__dirname, "..", "scripts", "qa", "provider-stats.js"), "--json", "--fixture", fixture, "--verify-oracle", "--opencode", bin, "--runtime", "opencode"],
    { encoding: "utf8" }
  );
  assert.equal(drift.status, 1, drift.stderr);
  const driftOut = JSON.parse(drift.stdout);
  assert.equal(driftOut.oracle.ok, false);
});
