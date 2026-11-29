#!/usr/bin/env node
"use strict";
/*
 * F-090 — Unified Runtime Phase 3: Cross-CLI Telemetry & Model Optimization.
 * Hermetic contract tests covering agy-store-lib, provider-stats, session-recon,
 * agent-report, kpi-lib, heal telemetry ingestion, and template/deployed parity.
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { DatabaseSync } = require("node:sqlite");

const ROOT = path.resolve(__dirname, "..");
const agyStore = require("../templates/scripts/qa/agy-store-lib.js");
const ps = require("../templates/scripts/qa/provider-stats.js");
const sr = require("../templates/scripts/qa/session-recon.js");
const kpi = require("../templates/scripts/qa/kpi-lib.js");
const heal = require("../templates/scripts/heal.js");
const AGENT_REPORT = path.join(ROOT, "templates", "scripts", "agent-report.js");

function makeTmpDir(t, prefix = "agy-telemetry-") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function createAgyStoreFixture(baseDir, conversations) {
  const agyRoot = path.join(baseDir, ".gemini", "antigravity-cli");
  const brainDir = path.join(agyRoot, "brain");
  fs.mkdirSync(brainDir, { recursive: true });
  const dbPath = path.join(agyRoot, "conversation_summaries.db");
  const db = new DatabaseSync(dbPath);
  db.exec(
    "CREATE TABLE conversation_summaries (" +
      "conversation_id TEXT PRIMARY KEY, title TEXT NOT NULL DEFAULT '', step_count INTEGER NOT NULL DEFAULT 0, " +
      "last_modified_time TEXT NOT NULL, workspace_uris TEXT NOT NULL, status TEXT NOT NULL DEFAULT '', " +
      "project_id TEXT NOT NULL DEFAULT '', agent_name TEXT NOT NULL DEFAULT '', " +
      "parent_conversation_id TEXT NOT NULL DEFAULT '', nesting_depth INTEGER NOT NULL DEFAULT 0, " +
      "last_user_input_time TEXT NOT NULL DEFAULT ''" +
    ")"
  );
  const insert = db.prepare(
    "INSERT INTO conversation_summaries (conversation_id, title, step_count, last_modified_time, workspace_uris, status, project_id, agent_name, parent_conversation_id, nesting_depth, last_user_input_time) " +
      "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
  );
  for (const c of conversations) {
    insert.run(
      c.id,
      c.title || "",
      c.stepCount || (c.lines ? c.lines.length : 0),
      c.lastModifiedTime || "2026-11-29 19:09:42.168430343+00:00",
      JSON.stringify(c.workspaceUris || []),
      c.status || "CASCADE_RUN_STATUS_IDLE",
      c.projectId || "default-cli-project",
      c.agentName || "",
      c.parentId || "",
      c.nestingDepth || 0,
      c.lastUserInputTime || c.lastModifiedTime || "2026-11-29 19:00:00.000000+00:00"
    );
    if (c.lines) {
      const logDir = c.flatTranscript
        ? path.join(brainDir, c.id)
        : path.join(brainDir, c.id, ".system_generated", "logs");
      fs.mkdirSync(logDir, { recursive: true });
      fs.writeFileSync(
        path.join(logDir, "transcript.jsonl"),
        c.lines.map((l) => (typeof l === "string" ? l : JSON.stringify(l))).join("\n") + "\n",
        "utf8"
      );
    }
  }
  db.close();
  return { agyRoot, dbPath, brainDir };
}

function createOpencodeV2Db(dbPath, projectRoot, sessions) {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec(
    "CREATE TABLE project (id TEXT PRIMARY KEY, worktree TEXT NOT NULL);" +
      "CREATE TABLE project_directory (project_id TEXT NOT NULL, directory TEXT NOT NULL);" +
      "CREATE TABLE session_v2 (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, parent_id TEXT, title TEXT, directory TEXT, agent TEXT, model TEXT, cost REAL, tokens_input INTEGER, tokens_output INTEGER, tokens_reasoning INTEGER, tokens_cache_read INTEGER, tokens_cache_write INTEGER, time_created INTEGER, time_updated INTEGER);" +
      "CREATE TABLE session_message (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, type TEXT NOT NULL, data TEXT NOT NULL, time_created INTEGER NOT NULL);"
  );
  db.prepare("INSERT INTO project (id, worktree) VALUES (?, ?)").run("proj_1", projectRoot);
  db.prepare("INSERT INTO project_directory (project_id, directory) VALUES (?, ?)").run("proj_1", projectRoot);
  const insSess = db.prepare(
    "INSERT INTO session_v2 VALUES (?, 'proj_1', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
  );
  const insMsg = db.prepare("INSERT INTO session_message VALUES (?, ?, 'assistant', ?, ?)");
  for (const s of sessions) {
    insSess.run(
      s.id,
      s.parentId || null,
      s.title || "",
      projectRoot,
      s.agent || "build",
      JSON.stringify({ id: s.model || "deepseek-v4.1-flash", providerID: s.provider || "opencode-go" }),
      s.cost ?? 0.25,
      s.input ?? 100,
      s.output ?? 50,
      s.reasoning ?? 10,
      s.cacheRead ?? 400,
      s.cacheWrite ?? 0,
      s.timeCreated ?? 1795900000000,
      s.timeUpdated ?? 1795900010000
    );
    const parts = s.parts || [{ type: "tool", name: "read", state: { input: { filePath: "a.js", offset: 1, limit: 10 }, status: "completed", output: "ok" } }];
    insMsg.run(`msg_${s.id}`, s.id, JSON.stringify({ content: parts }), s.timeCreated ?? 1795900000000);
  }
  db.close();
}

test("agy-store-lib parses conversation_summaries.db and brain transcripts, decodes args, tracks Orchestrator Neon handoffs, persona grants, hook denials, and fails loudly when strict DB is missing", (t) => {
  const tmp = makeTmpDir(t);
  const repoRoot = path.join(tmp, "repo");
  const worktreeRoot = path.join(tmp, ".worktrees", "repo", "f-090");
  fs.mkdirSync(repoRoot, { recursive: true });
  fs.mkdirSync(worktreeRoot, { recursive: true });

  const convPrimary = "11111111-1111-4111-8111-111111111111";
  const convChild = "22222222-2222-4222-8222-222222222222";
  const convOther = "33333333-3333-4333-8333-333333333333";

  const { agyRoot } = createAgyStoreFixture(tmp, [
    {
      id: convPrimary,
      title: "F-090 feature work",
      workspaceUris: [`file://${worktreeRoot}`],
      lastModifiedTime: "2026-11-29 19:09:42.168430343+00:00",
      lines: [
        { type: "USER_INPUT", content: "<USER_REQUEST>\nimplement F-090\n</USER_REQUEST>", created_at: "2026-11-29T18:55:00Z" },
        {
          type: "PLANNER_RESPONSE",
          model: "gemini-4-neon-high",
          input_tokens: 1000,
          cache_read_tokens: 9000,
          output_tokens: 200,
          created_at: "2026-11-29T18:55:05Z",
          tool_calls: [
            { name: "exit_plan_mode", args: { plan: "\"# Plan\"" } },
            { name: "run_workflow", args: { ScriptPath: "\"/repo/.agents/workflows/persona_dispatch.py\"", Args: "{\"persona\":\"planner\"}" } },
          ],
        },
        { type: "GENERIC", status: "DONE", content: "Plan exited", created_at: "2026-11-29T18:55:06Z" },
        { type: "GENERIC", status: "DONE", content: "Workflow completed", created_at: "2026-11-29T18:55:10Z" },
        {
          type: "PLANNER_RESPONSE",
          model: "gemini-4-hydrogen-high",
          input_tokens: 500,
          cache_read_tokens: 9500,
          output_tokens: 100,
          created_at: "2026-11-29T18:55:20Z",
          tool_calls: [
            { name: "run_command", args: { CommandLine: "\"grep -rn foo src/\"", WaitMsBeforeAsync: "5000" } },
            { name: "edit_file", args: { Path: "\"README.md\"", Target: "\"a\"", Replacement: "\"b\"" } },
          ],
        },
        { type: "GENERIC", status: "DONE", content: "src/a.js:1:foo", created_at: "2026-11-29T18:55:21Z" },
        { type: "GENERIC", status: "ERROR", error: "tool call denied by pre-tool hook: WORKTREE GUARD — denied", content: "denied", created_at: "2026-11-29T18:55:22Z" },
      ],
    },
    {
      id: convChild,
      title: "Planner subagent",
      parentId: convPrimary,
      flatTranscript: true,
      workspaceUris: [`file://${repoRoot}`],
      lastModifiedTime: "2026-11-29 19:09:50.100000+00:00",
      lines: [
        { type: "USER_INPUT", content: "[HARNESS_PERSONA_GRANT:planner-abcdef123456]\nWrite plan", created_at: "2026-11-29T18:56:00Z" },
        {
          type: "PLANNER_RESPONSE",
          model: "gemini-4-neon-high",
          input_tokens: 300,
          cache_read_tokens: 700,
          output_tokens: 50,
          created_at: "2026-11-29T18:56:02Z",
          tool_calls: [{ name: "read_file", args: { Path: "\"plan.md\"", StartLine: "1", EndLine: "20" } }],
        },
        { type: "GENERIC", status: "DONE", content: "lines 1-20", created_at: "2026-11-29T18:56:03Z" },
      ],
    },
    {
      id: convOther,
      title: "Different repo",
      workspaceUris: ["file:///tmp/some-other-repo"],
      lastModifiedTime: "2026-11-29 19:09:55+00:00",
      lines: [{ type: "PLANNER_RESPONSE", model: "gemini-4-neon-high", input_tokens: 99, output_tokens: 9 }],
    },
  ]);

  const res = agyStore.collectAgyStats({ agyRoot, root: repoRoot });
  assert.equal(res.available, true);
  assert.equal(res.sessions.length, 2, "matches linked worktree + main repo, excludes other repo");

  const primary = res.sessions.find((s) => s.id === `agy:${convPrimary}`);
  assert.ok(primary);
  assert.equal(primary.model, "Orchestrator (Neon)");
  assert.equal(primary.provider, "google");
  assert.equal(primary.costObserved, false);
  assert.equal(primary.turns, 2);
  assert.equal(primary.tokens.input, 1500);
  assert.equal(primary.tokens.cacheRead, 18500);
  assert.equal(primary.tokens.output, 300);
  assert.equal(primary.agy.plannerTurns, 1);
  assert.equal(primary.agy.executorTurns, 1);
  assert.equal(primary.agy.handoffRatio, 0.5);
  assert.equal(primary.agy.exitPlanModeCount, 1);
  assert.equal(primary.agy.workflowDispatches, 1);
  assert.equal(primary.agy.hookDenials, 1);
  assert.equal(primary.agy.toolErrors, 1);

  const runCmdPart = res.parts.find((p) => p.tool === "run_command");
  const decoded = JSON.parse(runCmdPart.input);
  assert.equal(decoded.CommandLine, "grep -rn foo src/", "double-encoded JSON args are unwrapped");
  assert.equal(decoded.WaitMsBeforeAsync, 5000);

  const child = res.sessions.find((s) => s.id === `agy:${convChild}`);
  assert.ok(child);
  assert.equal(child.parentId, `agy:${convPrimary}`);
  assert.equal(child.agy.personaGrant, "planner-abcdef123456");
  assert.equal(child.agy.persona, "planner");
  assert.equal(child.agy.transcriptFound, true);

  const eff = agyStore.summarizeAgyEfficiency(res.sessions);
  assert.equal(eff.orchestratorSessions, 1);
  assert.equal(eff.exitPlanModeCalls, 1);
  assert.equal(eff.personaGrantSessions, 1);
  assert.equal(eff.hookDenials, 1);

  assert.throws(
    () => agyStore.collectAgyStats({ agyRoot: path.join(tmp, "missing-agy"), root: repoRoot, strict: true }),
    /agy store unreachable/
  );
  const softMissing = agyStore.collectAgyStats({ agyRoot: path.join(tmp, "missing-agy"), root: repoRoot, strict: false });
  assert.equal(softMissing.available, false);
  assert.deepEqual(softMissing.sessions, []);
});

test("provider-stats supports --runtime opencode|agy|all, merges runtimes, scopes --session agy:<id>, and computes byRuntime & agyEfficiency", (t) => {
  const tmp = makeTmpDir(t);
  const repoRoot = path.join(tmp, "repo");
  fs.mkdirSync(repoRoot, { recursive: true });
  const ocDb = path.join(tmp, "opencode.db");
  const now = Date.parse("2026-11-29T20:00:00Z");

  createOpencodeV2Db(ocDb, repoRoot, [
    { id: "ses_oc_1", title: "OpenCode session", cost: 0.4, input: 200, cacheRead: 800, output: 100, timeCreated: now - 3600000, timeUpdated: now - 3000000 },
  ]);
  const convId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const { agyRoot } = createAgyStoreFixture(tmp, [
    {
      id: convId,
      title: "Agy session",
      workspaceUris: [`file://${repoRoot}`],
      lastModifiedTime: new Date(now - 1000000).toISOString(),
      lines: [
        { type: "USER_INPUT", content: "build", created_at: new Date(now - 2000000).toISOString() },
        {
          type: "PLANNER_RESPONSE",
          model: "gemini-4-neon-high",
          input_tokens: 100,
          cache_read_tokens: 900,
          output_tokens: 50,
          created_at: new Date(now - 1500000).toISOString(),
          tool_calls: [{ name: "exit_plan_mode", args: {} }],
        },
        { type: "GENERIC", status: "DONE", content: "ok" },
        {
          type: "PLANNER_RESPONSE",
          model: "gemini-4-hydrogen-high",
          input_tokens: 100,
          cache_read_tokens: 900,
          output_tokens: 50,
          created_at: new Date(now - 1000000).toISOString(),
          tool_calls: [{ name: "read_file", args: { Path: "\"a.js\"", StartLine: "1", EndLine: "10" } }],
        },
        { type: "GENERIC", status: "DONE", content: "ok" },
      ],
    },
  ]);

  const ocOnly = ps.collectStats({ root: repoRoot, dbPath: ocDb, agyRoot, opencode: "opencode", runtime: "opencode", now });
  assert.equal(ocOnly.sessions.length, 1);
  assert.equal(ocOnly.sessions[0].runtime, "opencode");

  const agyOnly = ps.collectStats({ root: repoRoot, dbPath: ocDb, agyRoot, runtime: "agy", now });
  assert.equal(agyOnly.sessions.length, 1);
  assert.equal(agyOnly.sessions[0].id, `agy:${convId}`);

  const both = ps.collectStats({ root: repoRoot, dbPath: ocDb, agyRoot, opencode: "opencode", runtime: "all", now });
  assert.equal(both.sessions.length, 2);
  const agg = ps.aggregateSessions(both.sessions);
  assert.equal(agg.byRuntime.opencode.sessions, 1);
  assert.equal(agg.byRuntime.opencode.cost, 0.4);
  assert.equal(agg.byRuntime.agy.sessions, 1);
  assert.equal(agg.byRuntime.agy.turns, 2);
  assert.equal(agg.agyEfficiency.orchestratorSessions, 1);
  assert.equal(agg.agyEfficiency.handoffRatio, 0.5);

  const scoped = ps.collectStats({ root: repoRoot, dbPath: ocDb, agyRoot, opencode: "opencode", runtime: "all", session: `agy:${convId}`, now });
  assert.equal(scoped.sessions.length, 1);
  assert.equal(scoped.meta.scope.rootId, `agy:${convId}`);

  assert.throws(() => ps.normalizeRuntime("bogus"), /invalid runtime/);
});

test("session-recon classifies agy run_command, read_file, edit_file, run_workflow, exit_plan_mode, hook denials, and runtime guard events", (t) => {
  const tmp = makeTmpDir(t);
  const repoRoot = path.join(tmp, "repo");
  fs.mkdirSync(path.join(repoRoot, ".agents"), { recursive: true });
  const ocDb = path.join(tmp, "opencode.db");
  const now = Date.parse("2026-11-29T20:00:00Z");

  createOpencodeV2Db(ocDb, repoRoot, [
    {
      id: "ses_oc_r",
      timeCreated: now - 3000000,
      timeUpdated: now - 2500000,
      parts: [{ type: "tool", name: "shell", state: { input: { command: "ls -la" }, status: "completed", output: "files" } }],
    },
  ]);
  const convId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const { agyRoot } = createAgyStoreFixture(tmp, [
    {
      id: convId,
      workspaceUris: [`file://${repoRoot}`],
      lastModifiedTime: new Date(now - 1000000).toISOString(),
      lines: [
        {
          type: "PLANNER_RESPONSE",
          model: "gemini-4-neon-high",
          input_tokens: 100,
          output_tokens: 20,
          created_at: new Date(now - 1200000).toISOString(),
          tool_calls: [
            { name: "run_command", args: { CommandLine: "\"grep -rn x src/\"" } },
            { name: "read_file", args: { Path: "\"src/a.js\"" } },
            { name: "exit_plan_mode", args: {} },
            { name: "run_workflow", args: { Description: "\"Dispatch planner\"", ScriptPath: "\"p.py\"" } },
            { name: "edit_file", args: { Path: "\"missing.js\"", Target: "\"a\"", Replacement: "\"b\"" } },
          ],
        },
        { type: "GENERIC", status: "DONE", content: "hit" },
        { type: "GENERIC", status: "DONE", content: "whole file" },
        { type: "GENERIC", status: "DONE", content: "exited" },
        { type: "GENERIC", status: "DONE", content: "dispatched" },
        { type: "GENERIC", status: "ERROR", error: "tool call denied by pre-tool hook: WORKTREE GUARD", content: "denied" },
      ],
    },
  ]);

  const recon = sr.collectRecon({
    root: repoRoot,
    dbPath: ocDb,
    agyRoot,
    opencode: "opencode",
    runtime: "all",
    now,
    guardEvents: [
      { kind: "orient", runtime: "agy", ts: "2026-11-29T18:00:00Z" },
      { kind: "band", runtime: "opencode", ts: "2026-11-29T18:05:00Z" },
    ],
  });
  const agg = sr.analyze(recon);
  assert.equal(agg.habits.bash, 2, "shell + run_command");
  assert.equal(agg.habits.inspectTotal, 2, "ls -la + grep -rn");
  assert.equal(agg.habits.read.total, 1);
  assert.equal(agg.habits.read.whole, 1);
  assert.equal(agg.habits.editErrors, 1);
  assert.equal(agg.habits.task.count, 1);
  assert.equal(agg.habits.agy.exitPlanMode, 1);
  assert.equal(agg.habits.agy.workflowDispatches, 1);
  assert.equal(agg.habits.agy.hookDenials, 1);
  assert.equal(agg.habits.orientation.sessions, 1, "agy session reached work tools after inspection");
  assert.equal(agg.guard.byRuntime.agy, 1);
  assert.equal(agg.guard.byRuntime.opencode, 1);
});

test("agent-report --cost joins agy:<uuid> and ses_* handoffs side by side and prints byRuntime and agyEfficiency", (t) => {
  const tmp = makeTmpDir(t);
  fs.mkdirSync(path.join(tmp, ".agents", "handoffs"), { recursive: true });
  fs.writeFileSync(
    path.join(tmp, ".agents", "handoffs", "F-010.md"),
    [
      "# Handoff F-010",
      "## Dispatch log",
      "- frontend-engineer -> opencode-go/deepseek-v4.1-flash -> shipped",
      "## Session metadata",
      "- session: ses_oc_10",
      "- work_type: feature",
      "- outcome: shipped",
    ].join("\n"),
    "utf8"
  );
  const uuid = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
  fs.writeFileSync(
    path.join(tmp, ".agents", "handoffs", "F-011.md"),
    [
      "# Handoff F-011",
      "## Dispatch log",
      "- planner -> pro -> shipped",
      "## Session metadata",
      `- session: agy:${uuid}`,
      "- work_type: feature",
      "- outcome: shipped",
    ].join("\n"),
    "utf8"
  );

  const fixturePath = path.join(tmp, "provider.json");
  const sessions = [
    {
      id: "ses_oc_10",
      parentId: null,
      runtime: "opencode",
      title: "F-010",
      directory: tmp,
      agent: "build",
      model: "deepseek-v4.1-flash",
      provider: "opencode-go",
      cost: 0.8,
      costObserved: true,
      tokens: { input: 200, output: 50, reasoning: 0, cacheRead: 800, cacheWrite: 0 },
      turns: 12,
      toolCalls: 10,
      maxIdentical: 1,
      loops: [],
    },
    {
      id: `agy:${uuid}`,
      parentId: null,
      runtime: "agy",
      title: "F-011",
      directory: tmp,
      agent: null,
      model: "Orchestrator (Neon)",
      provider: "google",
      cost: 0,
      costObserved: false,
      tokens: { input: 300, output: 80, reasoning: 0, cacheRead: 1700, cacheWrite: 0 },
      turns: 10,
      toolCalls: 8,
      maxIdentical: 1,
      loops: [],
      agy: {
        conversationId: uuid,
        models: ["gemini-4-neon-high", "gemini-4-hydrogen-high"],
        plannerTurns: 4,
        executorTurns: 6,
        exitPlanModeCount: 1,
        isOrchestrator: true,
        handoffRatio: 0.6,
        personaGrant: null,
        persona: null,
        workflowDispatches: 1,
        subagentDispatches: 0,
        hookDenials: 0,
        toolErrors: 0,
      },
    },
  ];
  fs.writeFileSync(fixturePath, JSON.stringify({ schema: "provider-stats/1", meta: { root: tmp, since: null }, sessions }), "utf8");

  const jsonRes = spawnSync(
    process.execPath,
    [AGENT_REPORT, "--cost", "--root", tmp, "--fixture", fixturePath, "--json"],
    { encoding: "utf8" }
  );
  assert.equal(jsonRes.status, 0, jsonRes.stderr);
  const parsed = JSON.parse(jsonRes.stdout);
  assert.equal(parsed.provider.join.matched, 2);
  assert.equal(parsed.provider.join.byFeature["F-010"].runtime, "opencode");
  assert.equal(parsed.provider.join.byFeature["F-011"].runtime, "agy");
  assert.equal(parsed.provider.join.costPerShippedFeature, 0.8, "subscription agy session does not dilute USD/feature");

  const humanRes = spawnSync(
    process.execPath,
    [AGENT_REPORT, "--cost", "--root", tmp, "--fixture", fixturePath],
    { encoding: "utf8" }
  );
  assert.equal(humanRes.status, 0, humanRes.stderr);
  assert.match(humanRes.stdout, /By runtime:/);
  assert.match(humanRes.stdout, /opencode/);
  assert.match(humanRes.stdout, /agy/);
  assert.match(humanRes.stdout, /Agy efficiency:/);
});

test("kpi-lib extractTelemetrySamples computes cross-CLI and agy efficiency KPIs", () => {
  const samples = kpi.extractTelemetrySamples(
    {
      providerStats: {
        aggregates: {
          totals: { primarySessions: 4, cacheReadShare: 0.9 },
          escalation: { count: 1 },
          resumes: { count: 2 },
          agyEfficiency: {
            sessions: 2,
            handoffRatio: 0.65,
            personaDispatchRate: 0.5,
            hookDenialRate: 0.02,
            toolErrorRate: 0.03,
          },
        },
      },
      reconAgg: {
        habits: { totalParts: 100, toolErrors: 4, hookDenials: 2, inspectShare: 0.1 },
      },
      agentReport: {
        provider: { join: { costPerShippedFeature: 1.25 } },
      },
    },
    { at: "2026-11-29T19:00:00.000Z" }
  );

  const byName = Object.fromEntries(samples.map((s) => [s.name, s.value]));
  assert.equal(byName.cache_hit_rate, 0.9);
  assert.equal(byName.escalation_rate, 0.25);
  assert.equal(byName.context_resets, 0.5);
  assert.equal(byName.orchestrator_handoff_ratio, 0.65);
  assert.equal(byName.persona_dispatch_rate, 0.5);
  assert.equal(byName.hook_denial_rate, 0.02);
  assert.equal(byName.tool_error_rate, 0.04);
  assert.equal(byName.wrong_tool_rate, 0.1);
  assert.equal(byName.cost_per_feature_usd, 1.25);

  const ids = new Set(kpi.KPI_CATALOG.map((k) => k.id));
  assert.ok(ids.has("orchestrator_handoff_ratio"));
  assert.ok(ids.has("persona_dispatch_rate"));
  assert.ok(ids.has("hook_denial_rate"));
});

test("heal report ingests both opencode and agy telemetry while preserving unobserved=true on empty tempdirs", async (t) => {
  const emptyDir = makeTmpDir(t, "heal-empty-");
  fs.mkdirSync(path.join(emptyDir, ".agents"), { recursive: true });
  fs.writeFileSync(path.join(emptyDir, ".agents", "heal.json"), JSON.stringify({ schema: "heal/1", mode: "observe" }));
  const emptyReport = heal.buildReport(emptyDir, { healDir: path.join(emptyDir, "store"), noWrite: true });
  assert.equal(emptyReport.unobserved, true, "empty tempdir remains unobserved");

  const tmp = makeTmpDir(t, "heal-dual-");
  const repoRoot = path.join(tmp, "repo");
  const storeDir = path.join(tmp, "heal-store");
  fs.mkdirSync(path.join(repoRoot, ".agents"), { recursive: true });
  fs.writeFileSync(path.join(repoRoot, ".agents", "heal.json"), JSON.stringify({ schema: "heal/1", mode: "observe" }));

  const now = Date.parse("2026-11-29T20:00:00Z");
  const ocDb = path.join(tmp, "opencode.db");
  createOpencodeV2Db(ocDb, repoRoot, [{ id: "ses_h1", timeCreated: now - 100000, timeUpdated: now - 50000 }]);
  const { agyRoot } = createAgyStoreFixture(tmp, [
    {
      id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
      workspaceUris: [`file://${repoRoot}`],
      lastModifiedTime: new Date(now - 50000).toISOString(),
      lines: [
        { type: "USER_INPUT", content: "fix" },
        {
          type: "PLANNER_RESPONSE",
          model: "gemini-4-neon-high",
          input_tokens: 100,
          cache_read_tokens: 900,
          output_tokens: 20,
          tool_calls: [{ name: "exit_plan_mode", args: {} }],
        },
        { type: "GENERIC", status: "DONE", content: "ok" },
        {
          type: "PLANNER_RESPONSE",
          model: "gemini-4-hydrogen-high",
          input_tokens: 100,
          cache_read_tokens: 900,
          output_tokens: 20,
          tool_calls: [{ name: "read_file", args: { Path: "\"a.js\"", StartLine: "1", EndLine: "5" } }],
        },
        { type: "GENERIC", status: "DONE", content: "ok" },
      ],
    },
  ]);

  const samples = heal.telemetrySamples(repoRoot, {
    since: "14d",
    runtime: "all",
    now,
    agyRoot,
    opencodeDb: ocDb,
  });
  assert.ok(samples.some((s) => s.name === "orchestrator_handoff_ratio" && s.value === 0.5));
  assert.ok(samples.some((s) => s.name === "cache_hit_rate" && s.value > 0.8));

  const report = heal.buildReport(
    repoRoot,
    { healDir: storeDir, since: "14d", noWrite: true, agyRoot, opencodeDb: ocDb },
    { now }
  );
  assert.equal(report.unobserved, false);
  const handoffRow = report.rows.find((r) => r.id === "orchestrator_handoff_ratio");
  assert.equal(handoffRow.value, 0.5);
});

test("template-vs-deployed telemetry files match byte-for-byte", () => {
  const pairs = [
    ["templates/scripts/qa/agy-store-lib.js", "scripts/qa/agy-store-lib.js"],
    ["templates/scripts/qa/provider-stats.js", "scripts/qa/provider-stats.js"],
    ["templates/scripts/qa/session-recon.js", "scripts/qa/session-recon.js"],
    ["templates/scripts/qa/kpi-lib.js", "scripts/qa/kpi-lib.js"],
    ["templates/scripts/agent-report.js", "scripts/agent-report.js"],
    ["templates/scripts/heal.js", "scripts/heal.js"],
  ];
  for (const [tmpl, deployed] of pairs) {
    const a = fs.readFileSync(path.join(ROOT, tmpl), "utf8");
    const b = fs.readFileSync(path.join(ROOT, deployed), "utf8");
    assert.strictEqual(a, b, `${deployed} matches ${tmpl} byte-for-byte`);
  }
});
