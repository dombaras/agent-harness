#!/usr/bin/env node
"use strict";
/*
 * store-oracle — independent cross-check of the harness's direct OpenCode
 * session-store read against `opencode stats --json` (OpenCode 2.3+).
 *
 * The harness reads `session_v2` + `session_message` directly. That is fast and
 * deterministic, but a store-shape change can silently zero a column or drop a
 * part type. The CLI reads the same store through its own path, so comparing the
 * two totals catches that drift without making the harness depend on the CLI at
 * runtime.
 *
 * The comparison is opt-in (`provider-stats --verify-oracle`), pure, and
 * hermetic in tests: `normalizeCliStats` / `normalizeHarnessStats` /
 * `compareOracle` take plain objects; only `readCliStats` spawns the CLI.
 *
 * Usage:
 *   node scripts/qa/store-oracle.js --project .
 *   node scripts/qa/store-oracle.js --days 30 --strict
 */

const { execFileSync } = require("child_process");

const DEFAULT_TOLERANCE = { ratio: 0.01, absolute: 5 };

function count(value, name) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) {
    throw new Error(`store-oracle: ${name} is not a non-negative number`);
  }
  return n;
}

function tokenBlock(tokens) {
  const t = tokens && typeof tokens === "object" ? tokens : {};
  const cache = t.cache && typeof t.cache === "object" ? t.cache : {};
  const input = count(t.input || 0, "tokens.input");
  const output = count(t.output || 0, "tokens.output");
  const reasoning = count(t.reasoning || 0, "tokens.reasoning");
  const cacheRead = count(t.cacheRead != null ? t.cacheRead : cache.read || 0, "tokens.cache.read");
  const cacheWrite = count(t.cacheWrite != null ? t.cacheWrite : cache.write || 0, "tokens.cache.write");
  return { input, output, reasoning, cacheRead, cacheWrite, total: input + output + reasoning };
}

/* `opencode stats --json --full` normally emits tools.totals; a partial JSON
 * (or a future shape) may only emit the per-tool `usage` rows. Derive totals
 * from either so the oracle degrades to the rows it was given. */
function toolTotals(tools) {
  const t = tools && typeof tools === "object" ? tools : {};
  if (t.totals && typeof t.totals === "object") {
    return {
      calls: count(t.totals.calls || 0, "tools.totals.calls"),
      succeeded: count(t.totals.succeeded || 0, "tools.totals.succeeded"),
      failed: count(t.totals.failed || 0, "tools.totals.failed"),
      unfinished: count(t.totals.unfinished || 0, "tools.totals.unfinished"),
    };
  }
  const usage = Array.isArray(t.usage) ? t.usage : [];
  return usage.reduce(
    (acc, row) => ({
      calls: acc.calls + count(row && row.calls || 0, "tools.usage.calls"),
      succeeded: acc.succeeded + count(row && row.succeeded || 0, "tools.usage.succeeded"),
      failed: acc.failed + count(row && row.failed || 0, "tools.usage.failed"),
      unfinished: acc.unfinished + count(row && row.unfinished || 0, "tools.usage.unfinished"),
    }),
    { calls: 0, succeeded: 0, failed: 0, unfinished: 0 }
  );
}

function normalizeCliStats(doc) {
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) {
    throw new Error("store-oracle: CLI output is not a JSON object");
  }
  if (doc.sessions == null) {
    throw new Error("store-oracle: CLI output has no `sessions` total (pass `opencode stats --json --full`)");
  }
  const tools = toolTotals(doc.tools);
  const tokens = tokenBlock(doc.tokens);
  return {
    sessions: count(doc.sessions, "sessions"),
    subagents: count(doc.subagents || 0, "subagents"),
    prompts: count(doc.prompts || 0, "prompts"),
    steps: count(doc.steps || 0, "steps"),
    tools,
    tokens,
    cost: Number(doc.cost) || 0,
  };
}

/* The harness `collectStats()` result: `{ sessions: [...] }` where each session
 * carries `parentId`, `turns`, `toolCalls`, `tokens`, `cost`. Parent/child split
 * matches the CLI's sessions/subagents split. */
function normalizeHarnessStats(stats) {
  const sessions = stats && Array.isArray(stats.sessions) ? stats.sessions : null;
  if (!sessions) throw new Error("store-oracle: harness stats have no `sessions` array");
  const totals = {
    sessions: 0,
    subagents: 0,
    prompts: 0,
    steps: 0,
    tools: { calls: 0, succeeded: 0, failed: 0, unfinished: 0 },
    tokens: { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    cost: 0,
  };
  for (const s of sessions) {
    if (s.parentId) totals.subagents += 1;
    else totals.sessions += 1;
    totals.steps += count(s.turns || 0, "session.turns");
    totals.tools.calls += count(s.toolCalls || 0, "session.toolCalls");
    const t = tokenBlock(s.tokens);
    for (const key of ["input", "output", "reasoning", "cacheRead", "cacheWrite"]) totals.tokens[key] += t[key];
    totals.tokens.total += t.total;
    totals.cost += Number(s.cost) || 0;
  }
  return totals;
}

function slackFor(cli, tolerance) {
  const t = { ...DEFAULT_TOLERANCE, ...(tolerance || {}) };
  return Math.max(count(t.absolute || 0, "tolerance.absolute"), Math.ceil(count(t.ratio || 0, "tolerance.ratio") * Math.max(0, cli)));
}

function check(name, harness, cli, tolerance) {
  const delta = harness - cli;
  const slack = slackFor(cli, tolerance);
  return { name, harness, cli, delta, slack, ok: Math.abs(delta) <= slack };
}

/* Compare normalized totals. `tolerance` defaults to a small live-store slack:
 * a concurrent session can add a tool call between the two reads; a store-shape
 * regression (V1 frozen table, dropped part type) is orders of magnitude bigger. */
function compareOracle(harness, cli, tolerance) {
  const checks = [
    check("sessions", harness.sessions, cli.sessions, tolerance),
    check("subagents", harness.subagents, cli.subagents, tolerance),
    check("toolCalls", harness.tools.calls, cli.tools.calls, tolerance),
    check("tokens.input", harness.tokens.input, cli.tokens.input, tolerance),
    check("tokens.output", harness.tokens.output, cli.tokens.output, tolerance),
    check("tokens.reasoning", harness.tokens.reasoning, cli.tokens.reasoning, tolerance),
    check("tokens.cacheRead", harness.tokens.cacheRead, cli.tokens.cacheRead, tolerance),
  ];
  return { ok: checks.every((c) => c.ok), checks };
}

function formatReport(result) {
  const lines = ["store-oracle — opencode CLI vs direct-DB totals"];
  for (const c of result.checks) {
    lines.push(
      `  ${c.ok ? "ok  " : "DRIFT"} ${c.name.padEnd(18)} harness ${String(c.harness).padStart(9)} · cli ${String(c.cli).padStart(9)} · delta ${String(c.delta).padStart(9)} · slack ${c.slack}`
    );
  }
  lines.push(result.ok ? "RESULT: green — store totals agree" : "RESULT: red — store shape drifted");
  return lines.join("\n");
}

function cliArgs({ days, project }) {
  const args = ["stats", "--json", "--full"];
  if (days != null) args.push("--days", String(days));
  else args.push("--all");
  if (project) args.push("--project", String(project));
  return args;
}

function defaultRun(opencode, args, opts = {}) {
  return execFileSync(opencode || "opencode", args, {
    cwd: opts.cwd || process.cwd(),
    encoding: "utf8",
    timeout: opts.timeout || 60000,
    maxBuffer: 32 * 1024 * 1024,
  });
}

function readCliStats({ opencode, days = null, project = ".", run = defaultRun, cwd } = {}) {
  const args = cliArgs({ days, project });
  let raw;
  try {
    raw = run(opencode, args, { cwd });
  } catch (e) {
    const hint = e && e.stderr ? String(e.stderr).trim().slice(0, 400) : e && e.message;
    throw new Error(`store-oracle: \`${opencode || "opencode"} ${args.join(" ")}\` failed: ${hint}`);
  }
  let doc;
  try {
    doc = JSON.parse(raw);
  } catch {
    throw new Error("store-oracle: CLI did not return valid JSON");
  }
  return normalizeCliStats(doc);
}

function verifyOracle(stats, opts = {}) {
  const harness = normalizeHarnessStats(stats);
  const cli = readCliStats(opts);
  return { ...compareOracle(harness, cli, opts.tolerance), harness, cli };
}

module.exports = {
  DEFAULT_TOLERANCE,
  normalizeCliStats,
  normalizeHarnessStats,
  compareOracle,
  formatReport,
  cliArgs,
  readCliStats,
  verifyOracle,
};
