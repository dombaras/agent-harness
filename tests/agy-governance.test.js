"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync, spawnSync } = require("child_process");

const ROOT = path.resolve(__dirname, "..");
const guard = require(path.join(ROOT, "templates", "scripts", "qa", "context-guard-core.js"));
const leaseLib = require(path.join(ROOT, "templates", "scripts", "qa", "lease-lib.js"));
const runLoop = require(path.join(ROOT, "templates", "scripts", "qa", "run-loop.js"));
const agyGuard = require(
  path.join(ROOT, "templates", ".agents", "plugins", "agent-harness", "hooks", "agy-guard.js")
);

const createdDirs = [];
function tmpdir(prefix = "agy-gov-") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  createdDirs.push(dir);
  return dir;
}

function initGitFixture(dir, branch = "main") {
  execFileSync("git", ["init", "-q", "-b", branch], { cwd: dir });
  execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: dir });
  execFileSync("git", ["config", "user.name", "Test"], { cwd: dir });
}

function copyHarnessScripts(dir) {
  fs.mkdirSync(path.join(dir, "scripts", "qa"), { recursive: true });
  for (const rel of [
    "scripts/qa/lease-lib.js",
    "scripts/qa/context-guard-core.js",
    "scripts/qa/outline-lib.js",
    "scripts/qa/capacity-lib.js",
    "scripts/qa/command-classifier.js",
    "scripts/qa/checkpoint-fallback.js",
    "scripts/qa/checkpoint-fallback.mjs",
    "scripts/qa/feature-resolver.js",
    "scripts/qa/run-loop.js",
    "scripts/qa/run-loop-core.mjs",
    "scripts/checkpoint.js",
  ]) {
    fs.copyFileSync(path.join(ROOT, "templates", rel), path.join(dir, rel));
  }
  fs.writeFileSync(path.join(dir, "scripts", "backlog.js"), "// stub\n");
  fs.writeFileSync(path.join(dir, "scripts", "harness-update.js"), "// stub\n");
  fs.writeFileSync(path.join(dir, "scripts", "serve.js"), "// stub\n");
  fs.writeFileSync(path.join(dir, "scripts", "orient.js"), 'process.stdout.write("ORIENT\\n");\n');
}

function writeHandoff(dir, stem, { count = 1, next = "run gates", phase = "implementing", session = "agy_s1" } = {}) {
  const file = path.join(dir, ".agents", "handoffs", `${stem}.md`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(
    file,
    [
      `# Handoff — ${stem}`,
      "",
      "## Checkpoint (resume)",
      "",
      `- feature: ${stem.split("-").slice(0, 2).join("-")}`,
      `- phase: ${phase}`,
      `- next_action: ${next}`,
      `- session: ${session}`,
      `- checkpoint_count: ${count}`,
      "",
    ].join("\n"),
    "utf8"
  );
  return file;
}

test.after(() => {
  for (const dir of createdDirs) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      /* best-effort */
    }
  }
});

// ------------------------------------------------------------------ 1. context-guard-core extensions

test("context-guard-core serializes/deserializes state cleanly, supports agy tools/update_steps without altering OpenCode text, and evaluates Stop continuation", () => {
  // State serialization round-trip + caps + corrupt fallback.
  const s = guard.createSessionState();
  s.turns = 14;
  s.band = "warning";
  s.requestLevel = "warn";
  s.requestTokens = 82000;
  s.startedAt = 1700000000000;
  s.baselineCheckpointCount = 2;
  s.codeModified = true;
  s.codeModifiedSinceGate = true;
  s.stopContinuations = 1;
  s.resumePending = true;
  s.lastInjectedHash = "deadbeef";
  s.injectedPersistentKeys.add("band:warning");
  s.injectedPersistentKeys.add("loop");
  for (let i = 0; i < 600; i++) {
    s.assistantIds.add(`m_${i}`);
    s.readSeen.add(`f_${i}`);
    s.toolCounts.set(`t_${i}`, i + 1);
  }
  s.gateRuns.set("test:quick", { count: 2, atFlag: 0 });
  const raw = guard.serializeSessionState(s);
  assert.strictEqual(raw.schema, guard.SESSION_STATE_SCHEMA);
  assert.strictEqual(raw.assistantIds.length, 500);
  assert.strictEqual(raw.readSeen.length, 500);
  assert.strictEqual(Object.keys(raw.toolCounts).length, 500);

  const restored = guard.deserializeSessionState(JSON.parse(JSON.stringify(raw)));
  assert.strictEqual(restored.turns, 14);
  assert.strictEqual(restored.band, "warning");
  assert.strictEqual(restored.codeModified, true);
  assert.strictEqual(restored.codeModifiedSinceGate, true);
  assert.strictEqual(restored.stopContinuations, 1);
  assert.strictEqual(restored.resumePending, true);
  assert.strictEqual(restored.lastInjectedHash, "deadbeef");
  assert.deepStrictEqual([...restored.injectedPersistentKeys], ["band:warning", "loop"]);
  assert.strictEqual(guard.deserializeSessionState({ lastInjectedHash: "old" }).injectedPersistentKeys.size, 0);
  assert.ok(restored.assistantIds instanceof Set);
  assert.strictEqual(restored.assistantIds.size, 500);
  assert.ok(restored.toolCounts instanceof Map);
  assert.strictEqual(restored.toolCounts.get("t_599"), 600);
  assert.deepStrictEqual(restored.gateRuns.get("test:quick"), { count: 2, atFlag: 0 });

  // Corrupt inputs return fresh default state.
  assert.strictEqual(guard.deserializeSessionState(null).turns, 0);
  assert.strictEqual(guard.deserializeSessionState("bad").turns, 0);

  // Agy tools materiality, exemptions, update_steps todos, and runtime-scoped wording.
  assert.strictEqual(guard.isLoopExempt("update_steps", {}), true);
  assert.strictEqual(guard.isLoopExempt("run_command", { CommandLine: "node scripts/serve.js status" }), true);
  assert.strictEqual(guard.isMaterial("edit_file", { Path: "src/a.js" }), true);
  assert.strictEqual(guard.isMaterial("run_workflow", {}), true);
  assert.strictEqual(guard.isMaterial("run_command", { CommandLine: "git commit -m x" }), true);

  const todoState = guard.createSessionState();
  todoState.materialCalls = 4;
  const todoRec = guard.noteTodoWrite(todoState, {
    steps: [
      { title: "Step one", status: "done" },
      { title: "Step two", status: "in_progress" },
      { title: "Step three", status: "skipped" },
    ],
  });
  assert.deepStrictEqual(todoRec, { recorded: true, count: 3, inProgress: 1, open: 1 });
  assert.strictEqual(todoState.todos[0].status, "completed");
  assert.strictEqual(todoState.todos[2].status, "cancelled");

  // OpenCode text vs agy text remain distinct.
  todoState.todoPending = "missing";
  todoState.editMissPending = true;
  const ocMsg = guard.composeGuardText(todoState, guard.parseThresholds(""), { runtime: "opencode" });
  const agyMsg = guard.composeGuardText(todoState, guard.parseThresholds(""), { runtime: "agy" });
  assert.match(ocMsg, /todowrite/);
  assert.match(ocMsg, /Glob/);
  assert.doesNotMatch(ocMsg, /update_steps/);
  assert.match(agyMsg, /update_steps/);
  assert.match(agyMsg, /npm run search/);
  assert.doesNotMatch(agyMsg, /todowrite/);

  // Worktree reroot helpers.
  const mainDir = "/tmp/repo";
  const wtDir = "/tmp/.worktrees/repo/f-091";
  assert.deepStrictEqual(guard.rewriteAgyCommandForWorktree("npm test", wtDir, mainDir), {
    command: `cd ${wtDir} && npm test`,
    via: "worktree",
  });
  assert.deepStrictEqual(guard.rewriteAgyCommandForWorktree("git commit -m hi", wtDir, mainDir), {
    command: `cd ${wtDir} && git commit -m hi`,
    via: "isolate",
  });
  assert.deepStrictEqual(
    guard.rewriteAgyCommandForWorktree(`cd ${mainDir} && git add a.js`, wtDir, mainDir),
    { command: `cd ${wtDir} && git add a.js`, via: "isolate" }
  );
  assert.deepStrictEqual(
    guard.rewriteAgyCommandForWorktree(`git -C ${mainDir} commit -m hi`, wtDir, mainDir),
    { command: `git -C ${wtDir} commit -m hi`, via: "isolate" }
  );
  assert.strictEqual(guard.rewriteAgyCommandForWorktree(`cd ${wtDir} && npm test`, wtDir, mainDir), null);
  assert.strictEqual(guard.rewriteAgyCommandForWorktree("cd /var/tmp && ls", wtDir, mainDir), null);
  assert.strictEqual(guard.rewriteAgyCommandForWorktree(`git -C ${wtDir} status`, wtDir, mainDir), null);

  assert.deepStrictEqual(
    guard.rewriteAgyFilePathForWorktree("src/app.js", mainDir, wtDir),
    { path: path.join(wtDir, "src/app.js"), rel: "src/app.js", via: "isolate" }
  );
  assert.strictEqual(guard.rewriteAgyFilePathForWorktree("README.md", mainDir, wtDir), null);
  assert.strictEqual(guard.rewriteAgyFilePathForWorktree(".agents/handoffs/F-091.md", mainDir, wtDir), null);
  assert.strictEqual(guard.rewriteAgyFilePathForWorktree(path.join(wtDir, "src/app.js"), mainDir, wtDir), null);

  // Verification gate detector & Stop continuation policy.
  assert.strictEqual(guard.isVerificationGateCommand("npm run test:quick"), true);
  assert.strictEqual(guard.isVerificationGateCommand("node scripts/qa/run-gates.js --phase=quick"), true);
  assert.strictEqual(guard.isVerificationGateCommand("node --test tests/foo.test.js"), true);
  assert.strictEqual(guard.isVerificationGateCommand("git status"), false);

  const contGate = guard.shouldContinueOnStop({
    codeModified: true,
    codeModifiedSinceGate: true,
    hasFeature: true,
    feature: "F-091",
    hasResumableCheckpoint: false,
    stopContinuations: 0,
  });
  assert.strictEqual(contGate.continue, true);
  assert.strictEqual(contGate.kind, "verify-gate");
  assert.match(contGate.reason, /test:quick/);

  const contCkpt = guard.shouldContinueOnStop({
    codeModified: true,
    codeModifiedSinceGate: false,
    hasFeature: true,
    feature: "F-091",
    hasResumableCheckpoint: false,
    stopContinuations: 0,
  });
  assert.strictEqual(contCkpt.continue, true);
  assert.strictEqual(contCkpt.kind, "missing-checkpoint");

  // Negative Stop continuation guards.
  assert.strictEqual(guard.shouldContinueOnStop({ codeModifiedSinceGate: true, continuationActive: true }).continue, false);
  assert.strictEqual(guard.shouldContinueOnStop({ codeModifiedSinceGate: true, fullyIdle: false }).continue, false);
  assert.strictEqual(guard.shouldContinueOnStop({ codeModifiedSinceGate: true, isChild: true }).continue, false);
  assert.strictEqual(guard.shouldContinueOnStop({ codeModifiedSinceGate: true, disabled: true }).continue, false);
  assert.strictEqual(guard.shouldContinueOnStop({ codeModifiedSinceGate: true, stopContinuations: 1 }).continue, false);
  assert.strictEqual(guard.shouldContinueOnStop({ codeModifiedSinceGate: true, terminationReason: "ERROR" }).continue, false);
  assert.strictEqual(guard.shouldContinueOnStop({ codeModifiedSinceGate: true, terminationReason: "USER_CANCELED" }).continue, false);
  assert.strictEqual(guard.shouldContinueOnStop({ codeModifiedSinceGate: true, band: "checkpoint" }).continue, false);
});

// ------------------------------------------------------------------ 2. lease-lib sidecar handling

test("lease-lib ignores .state.json and .persona.json sidecars in readLeases and removes .state.json on clear/prune", () => {
  const repo = tmpdir("agy-lease-sidecar-");
  const dir = leaseLib.leaseDir(repo);
  fs.mkdirSync(dir, { recursive: true });

  leaseLib.writeLease(repo, "agy_live1", { pid: process.pid, runtime: "agy" });
  fs.writeFileSync(path.join(dir, "agy_live1.state.json"), JSON.stringify({ schema: 1, turns: 3 }));
  fs.writeFileSync(path.join(dir, "agy_live1.persona.json"), JSON.stringify({ persona: "planner" }));

  const leases = leaseLib.readLeases(repo);
  assert.strictEqual(leases.length, 1);
  assert.strictEqual(leases[0].sessionID, "agy_live1");

  // Dead lease's .state.json is pruned while live lease's .state.json survives.
  const dead = spawnSync(process.execPath, ["-e", "process.exit(0)"]);
  leaseLib.writeLease(repo, "agy_dead1", { pid: dead.pid, runtime: "agy" });
  fs.writeFileSync(path.join(dir, "agy_dead1.state.json"), JSON.stringify({ schema: 1, turns: 9 }));

  const pruned = leaseLib.pruneLeases(repo);
  assert.strictEqual(pruned.length, 1);
  assert.strictEqual(pruned[0].sessionID, "agy_dead1");
  assert.strictEqual(fs.existsSync(path.join(dir, "agy_dead1.state.json")), false);
  assert.strictEqual(fs.existsSync(path.join(dir, "agy_live1.state.json")), true);

  leaseLib.clearLease(repo, "agy_live1");
  assert.strictEqual(fs.existsSync(path.join(dir, "agy_live1.state.json")), false);
});

// ------------------------------------------------------------------ 3. agy-guard PreToolUse reroot, PostToolUse/PreInvocation governance, and Stop verification

test("agy-guard reroutes edits/commands via PreToolUse overwrite when worktree pointer exists and denies without one", () => {
  const parent = tmpdir("agy-reroot-");
  const mainRepo = path.join(parent, "app");
  const wtRepo = path.join(parent, ".worktrees", "app", "f-091");
  fs.mkdirSync(mainRepo, { recursive: true });
  initGitFixture(mainRepo, "main");
  copyHarnessScripts(mainRepo);
  fs.writeFileSync(path.join(mainRepo, "README.md"), "# base\n");
  execFileSync("git", ["add", "README.md"], { cwd: mainRepo });
  execFileSync("git", ["commit", "-qm", "init"], { cwd: mainRepo });
  execFileSync("git", ["worktree", "add", "-q", "-b", "f-091", wtRepo], { cwd: mainRepo });

  // Without .worktree pointer, edit_file on main code path is denied.
  const denied = agyGuard.handleEvent(
    {
      hookEventName: "PreToolUse",
      conversationId: "rr-1",
      cwd: mainRepo,
      toolCall: { name: "edit_file", args: { Path: path.join(mainRepo, "src", "index.js") } },
    },
    { findAgyPid: () => process.pid }
  );
  assert.strictEqual(denied.decision, "deny");

  // With .worktree pointer, edit_file and replace_file_content and run_command are rerooted via overwrite.
  leaseLib.writeWorktree(mainRepo, "agy_rr-1", wtRepo);

  const editRw = agyGuard.handleEvent(
    {
      hookEventName: "PreToolUse",
      conversationId: "rr-1",
      cwd: mainRepo,
      toolCall: { name: "edit_file", args: { Path: path.join(mainRepo, "src", "index.js") } },
    },
    { findAgyPid: () => process.pid }
  );
  assert.deepStrictEqual(editRw, {
    decision: "allow",
    overwrite: { Path: path.join(wtRepo, "src", "index.js") },
  });

  const replaceRw = agyGuard.handleEvent(
    {
      hookEventName: "PreToolUse",
      conversationId: "rr-1",
      cwd: mainRepo,
      toolCall: { name: "replace_file_content", args: { TargetFile: "src/other.js" } },
    },
    { findAgyPid: () => process.pid }
  );
  assert.deepStrictEqual(replaceRw, {
    decision: "allow",
    overwrite: { TargetFile: path.join(wtRepo, "src", "other.js") },
  });

  const cmdRw = agyGuard.handleEvent(
    {
      hookEventName: "PreToolUse",
      conversationId: "rr-1",
      cwd: mainRepo,
      toolCall: { name: "run_command", args: { CommandLine: "git commit -m 'feat'" } },
    },
    { findAgyPid: () => process.pid }
  );
  assert.deepStrictEqual(cmdRw, {
    decision: "allow",
    overwrite: { CommandLine: `cd ${wtRepo} && git commit -m 'feat'` },
  });

  // Docs maintenance on main stays un-rerooted.
  const docEdit = agyGuard.handleEvent(
    {
      hookEventName: "PreToolUse",
      conversationId: "rr-1",
      cwd: mainRepo,
      toolCall: { name: "edit_file", args: { Path: path.join(mainRepo, "README.md") } },
    },
    { findAgyPid: () => process.pid }
  );
  assert.deepStrictEqual(docEdit, { decision: "allow" });

  const events = fs.readFileSync(path.join(mainRepo, ".agents", "guard-events.jsonl"), "utf8");
  assert.match(events, /"kind":"reroot"/);
});

test("agy-guard persists state across PostToolUse/PreInvocation, detects loops/failures/no_state/tokens/bands, writes F-082 context-resume, and enforces bounded Stop verify", () => {
  const parent = tmpdir("agy-gov-life-");
  const mainRepo = path.join(parent, "app");
  const wtRepo = path.join(parent, ".worktrees", "app", "f-091");
  fs.mkdirSync(mainRepo, { recursive: true });
  initGitFixture(mainRepo, "main");
  copyHarnessScripts(mainRepo);
  fs.writeFileSync(path.join(mainRepo, "README.md"), "# base\n");
  execFileSync("git", ["add", "README.md"], { cwd: mainRepo });
  execFileSync("git", ["commit", "-qm", "init"], { cwd: mainRepo });
  execFileSync("git", ["worktree", "add", "-q", "-b", "f-091", wtRepo], { cwd: mainRepo });
  copyHarnessScripts(wtRepo);

  // Lower thresholds so turn/no_state/request bands fire deterministically in a short test.
  fs.mkdirSync(path.join(wtRepo, ".agents", "memory"), { recursive: true });
  fs.writeFileSync(
    path.join(wtRepo, ".agents", "memory", "orchestration.md"),
    [
      "| `checkpoint_warning_turn` | 3 | warn |",
      "| `soft_turn_budget` | 4 | cp |",
      "| `compaction_target_turn` | 4 | cp |",
      "| `new_context_preference_turn` | 6 | nc |",
      "| `hard_safety_turn_limit` | 8 | hard |",
      "| `identical_tool_calls` | 3 | loop |",
      "| `same_failure_turns` | 2 | fail |",
      "| `no_state_grace_turns` | 1 | grace |",
      "| `no_state_change_turns` | 2 | ns |",
      "| observe | 50K | obs |",
      "| warn | 80K | warn |",
      "| checkpoint | 120K | cp |",
      "| intervene | 160K | int |",
    ].join("\n"),
    "utf8"
  );

  // Batch handoff stem mapped in BACKLOG.md (F-082 alignment).
  fs.writeFileSync(
    path.join(wtRepo, "BACKLOG.md"),
    [
      "# Board",
      "",
      "## In progress",
      "",
      "| ID | Epic | Task | Handoff |",
      "|---|---|---|---|",
      "| F-091 | unified-runtime | Phase 4 | .agents/handoffs/F-091-092.md |",
      "",
    ].join("\n"),
    "utf8"
  );
  writeHandoff(wtRepo, "F-091-092", { count: 2, next: "run gates", session: "agy_gov-1" });

  const transcript = path.join(parent, "transcript.jsonl");
  fs.writeFileSync(
    transcript,
    JSON.stringify({ type: "PLANNER_RESPONSE", input_tokens: 90000, cache_read_tokens: 5000 }) + "\n",
    "utf8"
  );

  // 1. SessionStart initializes state sidecar.
  agyGuard.handleEvent(
    { hookEventName: "SessionStart", conversationId: "gov-1", cwd: wtRepo },
    { findAgyPid: () => process.pid, spawnDetached: () => {} }
  );
  const statePath = agyGuard.stateFilePath(wtRepo, agyGuard.sanitizeSessionId("gov-1"));
  assert.ok(fs.existsSync(statePath), "SessionStart initialized .state.json");

  // 2. Identical read_file 3x triggers loop detection.
  for (let i = 0; i < 3; i++) {
    agyGuard.handleEvent(
      {
        hookEventName: "PreToolUse",
        conversationId: "gov-1",
        cwd: wtRepo,
        toolCall: { name: "read_file", args: { Path: "README.md", StartLine: 1, EndLine: 5 } },
      },
      { findAgyPid: () => process.pid }
    );
  }

  // 3. update_steps records todo state.
  agyGuard.handleEvent(
    {
      hookEventName: "PostToolUse",
      conversationId: "gov-1",
      cwd: wtRepo,
      toolCall: {
        name: "update_steps",
        args: { steps: [{ title: "Edit code", status: "in_progress" }] },
      },
    },
    { findAgyPid: () => process.pid }
  );

  // 4. Two identical tool failures trigger same-failure detector.
  for (let i = 0; i < 2; i++) {
    agyGuard.handleEvent(
      {
        hookEventName: "PostToolUse",
        conversationId: "gov-1",
        cwd: wtRepo,
        toolCall: { name: "run_command", args: { CommandLine: `node broken_${i}.js` } },
        error: "SyntaxError: unexpected token",
      },
      { findAgyPid: () => process.pid }
    );
  }

  // 5. Turn 1 -> Turn 2 -> Turn 3 (warning band + request warn + no_state after grace) -> Turn 4 (checkpoint band -> context-resume.json).
  const pre1 = agyGuard.handleEvent(
    { hookEventName: "PreInvocation", conversationId: "gov-1", cwd: wtRepo, invocationNum: 1, transcriptPath: transcript },
    { findAgyPid: () => process.pid }
  );
  assert.ok(pre1.injectSteps[0].systemMessage.systemMessage);
  assert.strictEqual(pre1.injectSteps[0].systemMessage.metadata, undefined);
  assert.match(pre1.injectSteps[0].systemMessage.systemMessage, /repeated identical tool call/i);
  assert.match(pre1.injectSteps[0].systemMessage.systemMessage, /same failure is repeating/i);
  assert.match(pre1.injectSteps[0].systemMessage.systemMessage, /already read this file/i);

  // One-shot reread notice was cleared after pre1; persistent warnings were already
  // injected into the append-only agy transcript, so pre1AfterClear suppresses duplicate injection immediately.
  const pre1AfterClear = agyGuard.handleEvent(
    { hookEventName: "PreInvocation", conversationId: "gov-1", cwd: wtRepo, invocationNum: 1, transcriptPath: transcript },
    { findAgyPid: () => process.pid }
  );
  assert.deepStrictEqual(pre1AfterClear, {});

  // Advance turns without material edits to cross checkpoint turn 4.
  for (const inv of [2, 3]) {
    agyGuard.handleEvent(
      { hookEventName: "PreInvocation", conversationId: "gov-1", cwd: wtRepo, invocationNum: inv, transcriptPath: transcript },
      { findAgyPid: () => process.pid }
    );
  }
  const pre4 = agyGuard.handleEvent(
    { hookEventName: "PreInvocation", conversationId: "gov-1", cwd: wtRepo, invocationNum: 4, transcriptPath: transcript },
    { findAgyPid: () => process.pid }
  );
  assert.match(pre4.injectSteps[0].systemMessage.systemMessage, /soft turn budget reached/);
  assert.match(pre4.injectSteps[0].systemMessage.systemMessage, /no material state change/);

  const markerPath = path.join(wtRepo, ".agents", "context-resume.json");
  assert.ok(fs.existsSync(markerPath), "PreInvocation wrote .agents/context-resume.json");
  const marker = JSON.parse(fs.readFileSync(markerPath, "utf8"));
  assert.strictEqual(marker.feature, "F-091");
  assert.strictEqual(marker.handoff, "F-091-092.md");
  assert.strictEqual(marker.sessionID, "agy_gov-1");
  assert.strictEqual(marker.checkpoint_count, 2);

  // 6. Stop verification continuation in a fresh low-turn session.
  agyGuard.handleEvent(
    { hookEventName: "SessionStart", conversationId: "gov-stop", cwd: wtRepo },
    { findAgyPid: () => process.pid, spawnDetached: () => {} }
  );
  agyGuard.handleEvent(
    {
      hookEventName: "PostToolUse",
      conversationId: "gov-stop",
      cwd: wtRepo,
      toolCall: { name: "edit_file", args: { Path: path.join(wtRepo, "src", "fix.js") } },
    },
    { findAgyPid: () => process.pid }
  );

  // Opt-out disables Stop continuation.
  const optOutStop = agyGuard.handleEvent(
    { hookEventName: "Stop", conversationId: "gov-stop", cwd: wtRepo, fullyIdle: true, terminationReason: "NO_TOOL_CALL" },
    { findAgyPid: () => process.pid, spawnDetached: () => {}, env: { AGENT_AGY_STOP_VERIFY: "0" } }
  );
  assert.deepStrictEqual(optOutStop, {});

  // Without opt-out, first Stop returns decision: continue.
  const firstStop = agyGuard.handleEvent(
    { hookEventName: "Stop", conversationId: "gov-stop", cwd: wtRepo, fullyIdle: true, terminationReason: "NO_TOOL_CALL" },
    { findAgyPid: () => process.pid, spawnDetached: () => {} }
  );
  assert.strictEqual(firstStop.decision, "continue");
  assert.match(firstStop.reason, /test:quick/);

  // continuationActive=true never loops.
  const activeContStop = agyGuard.handleEvent(
    { hookEventName: "Stop", conversationId: "gov-stop", cwd: wtRepo, fullyIdle: true, continuationActive: true },
    { findAgyPid: () => process.pid, spawnDetached: () => {} }
  );
  assert.deepStrictEqual(activeContStop, {});

  // Passing verification gate resets codeModifiedSinceGate & stopContinuations.
  agyGuard.handleEvent(
    {
      hookEventName: "PostToolUse",
      conversationId: "gov-stop",
      cwd: wtRepo,
      toolCall: { name: "run_command", args: { CommandLine: "npm run test:quick" } },
    },
    { findAgyPid: () => process.pid }
  );
  const cleanStop = agyGuard.handleEvent(
    { hookEventName: "Stop", conversationId: "gov-stop", cwd: wtRepo, fullyIdle: true, terminationReason: "NO_TOOL_CALL" },
    { findAgyPid: () => process.pid, spawnDetached: () => {} }
  );
  assert.deepStrictEqual(cleanStop, {});

  const events = fs.readFileSync(path.join(wtRepo, ".agents", "guard-events.jsonl"), "utf8");
  for (const kind of ["loop", "failure", "todo", "band", "request", "no_state", "context-resume", "stop-continue", "gate-pass"]) {
    assert.match(events, new RegExp(`"kind":"${kind}"`), `guard-events recorded ${kind}`);
  }
});

// ------------------------------------------------------------------ 4. main-checkout context-resume + delayed Stop arming

test("agy-guard main-checkout context-resume respects ambiguity/sibling leases and arms after Stop fallback checkpoint", () => {
  const mainRepo = tmpdir("agy-main-res-");
  initGitFixture(mainRepo, "main");
  copyHarnessScripts(mainRepo);
  fs.writeFileSync(path.join(mainRepo, "README.md"), "# main\n");
  execFileSync("git", ["add", "README.md"], { cwd: mainRepo });
  execFileSync("git", ["commit", "-qm", "init"], { cwd: mainRepo });
  fs.writeFileSync(
    path.join(mainRepo, "BACKLOG.md"),
    "# Board\n\n## In progress\n\n| id | p | epic | task | handoff |\n|---|---|---|---|---|\n| F-091 | P1 | unified-runtime | Phase 4 | .agents/handoffs/F-091.md |\n",
    "utf8"
  );
  fs.mkdirSync(path.join(mainRepo, ".agents", "memory"), { recursive: true });
  fs.writeFileSync(
    path.join(mainRepo, ".agents", "memory", "orchestration.md"),
    "| `checkpoint_warning_turn` | 1 | w |\n| `soft_turn_budget` | 2 | cp |\n| `compaction_target_turn` | 2 | cp |\n",
    "utf8"
  );

  // Start session BEFORE any checkpoint exists: Turn 2 crosses checkpoint band, sets resumePending=true,
  // and Stop writes the fallback checkpoint AND arms .agents/context-resume.json with main: true.
  agyGuard.handleEvent(
    { hookEventName: "SessionStart", conversationId: "main-1", cwd: mainRepo },
    { findAgyPid: () => process.pid, spawnDetached: () => {} }
  );
  agyGuard.handleEvent(
    { hookEventName: "PreInvocation", conversationId: "main-1", cwd: mainRepo, invocationNum: 1 },
    { findAgyPid: () => process.pid }
  );
  agyGuard.handleEvent(
    { hookEventName: "PreInvocation", conversationId: "main-1", cwd: mainRepo, invocationNum: 2 },
    { findAgyPid: () => process.pid }
  );
  assert.strictEqual(fs.existsSync(path.join(mainRepo, ".agents", "context-resume.json")), false);

  agyGuard.handleEvent(
    { hookEventName: "Stop", conversationId: "main-1", cwd: mainRepo, fullyIdle: true, terminationReason: "NO_TOOL_CALL" },
    { findAgyPid: () => process.pid, spawnDetached: () => {} }
  );
  const markerPath = path.join(mainRepo, ".agents", "context-resume.json");
  assert.ok(fs.existsSync(markerPath), "Stop armed main context-resume.json after fallback checkpoint");
  const marker = JSON.parse(fs.readFileSync(markerPath, "utf8"));
  assert.strictEqual(marker.main, true);
  assert.strictEqual(marker.feature, "F-091");

  // Sibling live session blocks main-checkout marker write.
  fs.unlinkSync(markerPath);
  leaseLib.writeLease(mainRepo, "agy_sibling", { pid: process.pid, runtime: "agy" });
  agyGuard.handleEvent(
    { hookEventName: "SessionStart", conversationId: "main-2", cwd: mainRepo },
    { findAgyPid: () => process.pid, spawnDetached: () => {} }
  );
  agyGuard.handleEvent(
    { hookEventName: "PreInvocation", conversationId: "main-2", cwd: mainRepo, invocationNum: 1 },
    { findAgyPid: () => process.pid }
  );
  agyGuard.handleEvent(
    { hookEventName: "PreInvocation", conversationId: "main-2", cwd: mainRepo, invocationNum: 2 },
    { findAgyPid: () => process.pid }
  );
  assert.strictEqual(fs.existsSync(markerPath), false, "sibling lease skips main context-resume");
});

// ------------------------------------------------------------------ 5. stream-json & agent-harness run --agent agy / opencode E2E

test("run-loop-core parses agy stream-json and classifies technical failures and context overflows", () => {
  const okStream = [
    JSON.stringify({ event: "init", conversation_id: "c-123", init: { model: "Orchestrator (Neon)" } }),
    JSON.stringify({ event: "step_update", step_update: { step_index: 1, text_delta: "Hello " } }),
    JSON.stringify({ event: "step_update", step_update: { step_index: 1, text_delta: "world\n" } }),
    JSON.stringify({
      event: "result",
      result: {
        conversation_id: "c-123",
        status: "SUCCESS",
        response: "Hello world\n",
        num_turns: 2,
        duration_seconds: 1.5,
        usage: { input_tokens: 1200, output_tokens: 45 },
      },
    }),
  ].join("\n");

  const okClass = runLoop.classifyAgyPhaseResult({ stdout: okStream, stderr: "", exitCode: 0 });
  assert.strictEqual(okClass.ok, true);
  assert.strictEqual(okClass.technicalFailure, false);
  assert.strictEqual(okClass.contextOverflow, false);
  assert.strictEqual(okClass.sessionID, "agy_c-123");
  assert.strictEqual(okClass.parsed.model, "Orchestrator (Neon)");
  assert.strictEqual(okClass.parsed.response, "Hello world\n");

  const techStream = [
    JSON.stringify({ event: "init", conversation_id: "c-429", init: { model: "gemini-4-neon-high" } }),
    JSON.stringify({ event: "result", result: { status: "ERROR", error: "HTTP 429 Too Many Requests: quota exceeded" } }),
  ].join("\n");
  const techClass = runLoop.classifyAgyPhaseResult({ stdout: techStream, stderr: "", exitCode: 1 });
  assert.strictEqual(techClass.ok, false);
  assert.strictEqual(techClass.technicalFailure, true);
  assert.strictEqual(techClass.contextOverflow, false);

  const overflowStream = [
    JSON.stringify({ event: "init", conversation_id: "c-ovf" }),
    JSON.stringify({ event: "result", result: { status: "MAX_TOKEN_BUDGET_EXCEEDED", error: "token budget exceeded" } }),
  ].join("\n");
  const ovfClass = runLoop.classifyAgyPhaseResult({ stdout: overflowStream, stderr: "", exitCode: 1 });
  assert.strictEqual(ovfClass.ok, false);
  assert.strictEqual(ovfClass.contextOverflow, true);
  assert.strictEqual(ovfClass.technicalFailure, false);
});

test("agent-harness run --agent agy and --agent opencode chain across budget boundaries and stop on technical failures", () => {
  const cli = path.join(ROOT, "bin", "agent-harness.js");

  // 1. Multi-phase agy runner with fake agy invoking real agy-guard.js hooks + stream-json.
  const repo = tmpdir("agy-run-e2e-");
  initGitFixture(repo, "f-991");
  copyHarnessScripts(repo);
  fs.mkdirSync(path.join(repo, ".agents", "memory"), { recursive: true });
  fs.writeFileSync(
    path.join(repo, ".agents", "memory", "orchestration.md"),
    "| `checkpoint_warning_turn` | 1 | w |\n| `soft_turn_budget` | 2 | cp |\n| `compaction_target_turn` | 2 | cp |\n",
    "utf8"
  );
  fs.writeFileSync(
    path.join(repo, "BACKLOG.md"),
    "# Board\n\n## In progress\n\n| id | p | epic | task | handoff |\n|---|---|---|---|---|\n| F-991 | P1 | test | Demo | .agents/handoffs/F-991.md |\n\n## Archive (shipped · done)\n\n| id | p | epic | task | closed |\n|---|---|---|---|---|\n",
    "utf8"
  );
  writeHandoff(repo, "F-991", { count: 1, next: "continue", session: "agy_init" });
  fs.writeFileSync(path.join(repo, "README.md"), "# test\n");
  execFileSync("git", ["add", "-A"], { cwd: repo });
  execFileSync("git", ["commit", "-qm", "init"], { cwd: repo });

  const agyHookPath = path.join(
    ROOT,
    "templates",
    ".agents",
    "plugins",
    "agent-harness",
    "hooks",
    "agy-guard.js"
  );
  const fakeBin = tmpdir("agy-fake-bin-");
  const fakeAgy = path.join(fakeBin, "fake-agy.js");
  const phaseCounter = path.join(fakeBin, "phase.txt");
  fs.writeFileSync(
    fakeAgy,
    [
      "#!/usr/bin/env node",
      "const fs = require('fs');",
      "const path = require('path');",
      "const { spawnSync } = require('child_process');",
      `const hook = ${JSON.stringify(agyHookPath)};`,
      `const counterFile = ${JSON.stringify(phaseCounter)};`,
      "const phase = (fs.existsSync(counterFile) ? Number(fs.readFileSync(counterFile, 'utf8')) : 0) + 1;",
      "fs.writeFileSync(counterFile, String(phase));",
      "const args = process.argv.slice(2);",
      "if (args.includes('--version')) { console.log('agy 1.5.19'); process.exit(0); }",
      "const runHook = (payload) => spawnSync(process.execPath, [hook], { input: JSON.stringify(payload), encoding: 'utf8' });",
      "const cwd = process.cwd();",
      "const cid = `phase-${phase}`;",
      "if (phase === 1) {",
      "  runHook({ hookEventName: 'SessionStart', conversationId: cid, cwd });",
      "  runHook({ hookEventName: 'PreInvocation', conversationId: cid, cwd, invocationNum: 1 });",
      "  runHook({ hookEventName: 'PreInvocation', conversationId: cid, cwd, invocationNum: 2 });",
      "  // Simulate model advancing checkpoint at soft budget.",
      "  const handoff = path.join(cwd, '.agents', 'handoffs', 'F-991.md');",
      "  fs.writeFileSync(handoff, '# Handoff — F-991\\n\\n## Checkpoint (resume)\\n\\n- feature: F-991\\n- phase: implementing\\n- next_action: continue remaining verification\\n- checkpoint_count: 2\\n');",
      "  runHook({ hookEventName: 'Stop', conversationId: cid, cwd, fullyIdle: true, terminationReason: 'NO_TOOL_CALL' });",
      "  console.log(JSON.stringify({ event: 'init', conversation_id: cid, init: { model: 'Orchestrator (Neon)' } }));",
      "  console.log(JSON.stringify({ event: 'result', result: { conversation_id: cid, status: 'SUCCESS', response: 'Phase 1 checkpointed\\n', num_turns: 2 } }));",
      "} else {",
      "  runHook({ hookEventName: 'SessionStart', conversationId: cid, cwd });",
      "  fs.writeFileSync(path.join(cwd, 'BACKLOG.md'), '# Board\\n\\n## In progress\\n\\n| id | p | epic | task | handoff |\\n|---|---|---|---|---|\\n\\n## Archive (shipped · done)\\n\\n| id | p | epic | task | closed |\\n|---|---|---|---|---|\\n| F-991 | P1 | test | Demo | shipped |\\n');",
      "  console.log(JSON.stringify({ event: 'init', conversation_id: cid, init: { model: 'Orchestrator (Neon)' } }));",
      "  console.log(JSON.stringify({ event: 'result', result: { conversation_id: cid, status: 'SUCCESS', response: 'Phase 2 landed\\n', num_turns: 1 } }));",
      "}",
    ].join("\n"),
    "utf8"
  );
  fs.chmodSync(fakeAgy, 0o755);

  const agyRun = spawnSync(
    process.execPath,
    [cli, "run", "--target", repo, "--agent", "agy", "--agy", fakeAgy, "--feature", "F-991", "--max-phases", "3"],
    { encoding: "utf8" }
  );
  assert.strictEqual(agyRun.status, 0, agyRun.stderr + "\n" + agyRun.stdout);
  assert.match(agyRun.stdout, /Phase 1 checkpointed/);
  assert.match(agyRun.stdout, /context boundary after checkpoint 2 — resuming F-991/);
  assert.match(agyRun.stdout, /Phase 2 landed/);
  assert.match(agyRun.stdout, /run: done — F-991 is archived/);
  assert.ok(fs.existsSync(path.join(repo, ".agents", "guard-events.jsonl")));
  const agyEvents = fs.readFileSync(path.join(repo, ".agents", "guard-events.jsonl"), "utf8");
  assert.match(agyEvents, /"kind":"context-resume"/);

  // 2. Technical failure in stream-json stops immediately on Phase 1.
  const fakeTechAgy = path.join(fakeBin, "fake-tech-agy.js");
  fs.writeFileSync(
    fakeTechAgy,
    [
      "#!/usr/bin/env node",
      "console.log(JSON.stringify({ event: 'init', conversation_id: 'tech-1' }));",
      "console.log(JSON.stringify({ event: 'result', result: { conversation_id: 'tech-1', status: 'ERROR', error: 'HTTP 429 Too Many Requests' } }));",
      "process.exit(1);",
    ].join("\n"),
    "utf8"
  );
  fs.chmodSync(fakeTechAgy, 0o755);
  fs.writeFileSync(
    path.join(repo, "BACKLOG.md"),
    "# Board\n\n## In progress\n\n| id | p | epic | task | handoff |\n|---|---|---|---|---|\n| F-991 | P1 | test | Demo | .agents/handoffs/F-991.md |\n\n## Archive (shipped · done)\n\n| id | p | epic | task | closed |\n|---|---|---|---|---|\n",
    "utf8"
  );
  const techRun = spawnSync(
    process.execPath,
    [cli, "run", "--target", repo, "--agent", "agy", "--agy", fakeTechAgy, "--feature", "F-991", "--max-phases", "3"],
    { encoding: "utf8" }
  );
  assert.strictEqual(techRun.status, 1);
  assert.match(techRun.stdout, /technical\/infrastructure error/);

  // 3. Multi-phase opencode runner smoke across a budget boundary.
  const ocRepo = tmpdir("oc-run-e2e-");
  initGitFixture(ocRepo, "f-992");
  copyHarnessScripts(ocRepo);
  fs.writeFileSync(
    path.join(ocRepo, "BACKLOG.md"),
    "# Board\n\n## In progress\n\n| id | p | epic | task | handoff |\n|---|---|---|---|---|\n| F-992 | P1 | test | Demo | .agents/handoffs/F-992.md |\n\n## Archive (shipped · done)\n\n| id | p | epic | task | closed |\n|---|---|---|---|---|\n",
    "utf8"
  );
  writeHandoff(ocRepo, "F-992", { count: 1, next: "continue", session: "ses_init" });
  const fakeOc = path.join(fakeBin, "fake-opencode.js");
  const ocCounter = path.join(fakeBin, "oc-phase.txt");
  fs.writeFileSync(
    fakeOc,
    [
      "#!/usr/bin/env node",
      "const fs = require('fs');",
      "const path = require('path');",
      `const counterFile = ${JSON.stringify(ocCounter)};`,
      "const phase = (fs.existsSync(counterFile) ? Number(fs.readFileSync(counterFile, 'utf8')) : 0) + 1;",
      "fs.writeFileSync(counterFile, String(phase));",
      "const cwd = process.cwd();",
      "if (phase === 1) {",
      "  fs.writeFileSync(path.join(cwd, '.agents', 'handoffs', 'F-992.md'), '# Handoff\\n\\n## Checkpoint (resume)\\n\\n- feature: F-992\\n- phase: implementing\\n- next_action: continue remaining verification\\n- checkpoint_count: 2\\n');",
      "  fs.writeFileSync(path.join(cwd, '.agents', 'context-resume.json'), JSON.stringify({ schema: 1, feature: 'F-992', handoff: 'F-992.md', sessionID: 'ses_1', at: new Date().toISOString(), checkpoint_count: 2 }));",
      "} else {",
      "  fs.writeFileSync(path.join(cwd, 'BACKLOG.md'), '# Board\\n\\n## In progress\\n\\n| id | p | epic | task | handoff |\\n|---|---|---|---|---|\\n\\n## Archive (shipped · done)\\n\\n| id | p | epic | task | closed |\\n|---|---|---|---|---|\\n| F-992 | P1 | test | Demo | shipped |\\n');",
      "}",
    ].join("\n"),
    "utf8"
  );
  fs.chmodSync(fakeOc, 0o755);
  const ocRun = spawnSync(
    process.execPath,
    [cli, "run", "--target", ocRepo, "--agent", "opencode", "--opencode", fakeOc, "--feature", "F-992", "--max-phases", "3"],
    { encoding: "utf8" }
  );
  assert.strictEqual(ocRun.status, 0, ocRun.stderr + "\n" + ocRun.stdout);
  assert.match(ocRun.stdout, /context boundary after checkpoint 2 — resuming F-992/);
  assert.match(ocRun.stdout, /run: done — F-992 is archived/);
});

// ------------------------------------------------------------------ 6. Template-vs-deployed byte parity

test("template-vs-deployed F-091 governance files match byte-for-byte", () => {
  const pairs = [
    ["templates/scripts/qa/lease-lib.js", "scripts/qa/lease-lib.js"],
    ["templates/scripts/qa/context-guard-core.js", "scripts/qa/context-guard-core.js"],
    ["templates/scripts/qa/run-loop-core.mjs", "scripts/qa/run-loop-core.mjs"],
    ["templates/.agents/plugins/agent-harness/hooks.json", ".agents/plugins/agent-harness/hooks.json"],
    [
      "templates/.agents/plugins/agent-harness/hooks/agy-guard.js",
      ".agents/plugins/agent-harness/hooks/agy-guard.js",
    ],
  ];
  for (const [tRel, dRel] of pairs) {
    const tBuf = fs.readFileSync(path.join(ROOT, tRel));
    const dBuf = fs.readFileSync(path.join(ROOT, dRel));
    assert.ok(tBuf.equals(dBuf), `${dRel} must match ${tRel} byte-for-byte`);
  }
});

// ------------------------------------------------------------------ 7. agy Context Guard delta dedup & /compact guidance

test("agy Context Guard suppresses band re-injection oscillation on one-shot toggles and emits agy /compact guidance", () => {
  // OpenCode BAND_TEXT remains untouched while agy bandText advises /compact at checkpoint and new-context.
  assert.strictEqual(guard.bandText("checkpoint"), guard.BAND_TEXT.checkpoint);
  assert.strictEqual(guard.bandText("checkpoint", { runtime: "opencode" }), guard.BAND_TEXT.checkpoint);
  assert.strictEqual(guard.bandText("new-context", { runtime: "opencode" }), guard.BAND_TEXT["new-context"]);
  assert.doesNotMatch(guard.BAND_TEXT.checkpoint, /\/compact/);
  assert.doesNotMatch(guard.BAND_TEXT["new-context"], /\/compact/);
  assert.match(guard.bandText("checkpoint", { runtime: "agy" }), /soft turn budget reached/);
  assert.match(guard.bandText("checkpoint", { runtime: "agy" }), /\/compact/);
  assert.match(guard.bandText("new-context", { runtime: "agy" }), /\/compact/);
  assert.match(guard.bandText("new-context", { runtime: "agy" }), /200K/);

  const parent = tmpdir("agy-delta-band-");
  const mainRepo = path.join(parent, "app");
  const wtRepo = path.join(parent, ".worktrees", "app", "f-093");
  fs.mkdirSync(mainRepo, { recursive: true });
  initGitFixture(mainRepo, "main");
  copyHarnessScripts(mainRepo);
  fs.writeFileSync(path.join(mainRepo, "README.md"), "# base\n");
  execFileSync("git", ["add", "README.md"], { cwd: mainRepo });
  execFileSync("git", ["commit", "-qm", "init"], { cwd: mainRepo });
  execFileSync("git", ["worktree", "add", "-q", "-b", "f-093", wtRepo], { cwd: mainRepo });
  copyHarnessScripts(wtRepo);

  const transcript = path.join(parent, "transcript.jsonl");
  const writeTokens = (tokens) =>
    fs.writeFileSync(
      transcript,
      JSON.stringify({ type: "PLANNER_RESPONSE", input_tokens: tokens, cache_read_tokens: 0 }) + "\n",
      "utf8"
    );

  agyGuard.handleEvent(
    { hookEventName: "SessionStart", conversationId: "delta-1", cwd: wtRepo },
    { findAgyPid: () => process.pid, spawnDetached: () => {} }
  );

  // Turn 1: 130K request tokens hits checkpoint band -> injects checkpoint + /compact once.
  writeTokens(130000);
  const t1 = agyGuard.handleEvent(
    { hookEventName: "PreInvocation", conversationId: "delta-1", cwd: wtRepo, invocationNum: 1, transcriptPath: transcript },
    { findAgyPid: () => process.pid }
  );
  const msg1 = t1.injectSteps[0].systemMessage.systemMessage;
  assert.match(msg1, /soft turn budget reached/);
  assert.match(msg1, /\/compact/);

  // Turn 2: one-shot shell-inspect advisory arms while checkpoint band remains active ->
  // injects ONLY TOOL GUARD without repeating CONTEXT GUARD checkpoint text.
  agyGuard.handleEvent(
    {
      hookEventName: "PreToolUse",
      conversationId: "delta-1",
      cwd: wtRepo,
      toolCall: { name: "run_command", args: { CommandLine: "grep -rn foo src/" } },
    },
    { findAgyPid: () => process.pid }
  );
  const t2 = agyGuard.handleEvent(
    { hookEventName: "PreInvocation", conversationId: "delta-1", cwd: wtRepo, invocationNum: 2, transcriptPath: transcript },
    { findAgyPid: () => process.pid }
  );
  const msg2 = t2.injectSteps[0].systemMessage.systemMessage;
  assert.match(msg2, /TOOL GUARD/);
  assert.doesNotMatch(msg2, /soft turn budget reached/);

  // Turn 3: after clearOneShot, checkpoint band is still active -> returns {} (no oscillation re-injection!).
  const t3 = agyGuard.handleEvent(
    { hookEventName: "PreInvocation", conversationId: "delta-1", cwd: wtRepo, invocationNum: 3, transcriptPath: transcript },
    { findAgyPid: () => process.pid }
  );
  assert.deepStrictEqual(t3, {});

  // Turn 4: 3 material edits without update_steps triggers TODO GUARD once -> again NO checkpoint re-injection.
  for (let i = 0; i < 3; i++) {
    const toolCall = { name: "edit_file", args: { Path: path.join(wtRepo, `f${i}.js`) } };
    agyGuard.handleEvent(
      { hookEventName: "PreToolUse", conversationId: "delta-1", cwd: wtRepo, toolCall },
      { findAgyPid: () => process.pid }
    );
    agyGuard.handleEvent(
      { hookEventName: "PostToolUse", conversationId: "delta-1", cwd: wtRepo, toolCall },
      { findAgyPid: () => process.pid }
    );
  }
  const t4 = agyGuard.handleEvent(
    { hookEventName: "PreInvocation", conversationId: "delta-1", cwd: wtRepo, invocationNum: 4, transcriptPath: transcript },
    { findAgyPid: () => process.pid }
  );
  const msg4 = t4.injectSteps[0].systemMessage.systemMessage;
  assert.match(msg4, /TODO GUARD/);
  assert.doesNotMatch(msg4, /soft turn budget reached/);

  // Turn 5: steady turn after TODO clear returns {} again.
  const t5 = agyGuard.handleEvent(
    { hookEventName: "PreInvocation", conversationId: "delta-1", cwd: wtRepo, invocationNum: 5, transcriptPath: transcript },
    { findAgyPid: () => process.pid }
  );
  assert.deepStrictEqual(t5, {});

  // Turn 6: crossing 165K escalates to new-context band -> emits once with /compact, then suppresses turn 7.
  writeTokens(165000);
  const t6 = agyGuard.handleEvent(
    { hookEventName: "PreInvocation", conversationId: "delta-1", cwd: wtRepo, invocationNum: 6, transcriptPath: transcript },
    { findAgyPid: () => process.pid }
  );
  const msg6 = t6.injectSteps[0].systemMessage.systemMessage;
  assert.match(msg6, /strong new-context preference/);
  assert.match(msg6, /\/compact/);
  assert.doesNotMatch(msg6, /soft turn budget reached/);
  const t7 = agyGuard.handleEvent(
    { hookEventName: "PreInvocation", conversationId: "delta-1", cwd: wtRepo, invocationNum: 7, transcriptPath: transcript },
    { findAgyPid: () => process.pid }
  );
  assert.deepStrictEqual(t7, {});

  // Turn 8: simulated /compact drops requestTokens to 40K (band -> null); Turn 9 re-growth to 125K re-arms checkpoint.
  writeTokens(40000);
  const t8 = agyGuard.handleEvent(
    { hookEventName: "PreInvocation", conversationId: "delta-1", cwd: wtRepo, invocationNum: 8, transcriptPath: transcript },
    { findAgyPid: () => process.pid }
  );
  assert.deepStrictEqual(t8, {});
  writeTokens(125000);
  const t9 = agyGuard.handleEvent(
    { hookEventName: "PreInvocation", conversationId: "delta-1", cwd: wtRepo, invocationNum: 9, transcriptPath: transcript },
    { findAgyPid: () => process.pid }
  );
  assert.match(t9.injectSteps[0].systemMessage.systemMessage, /soft turn budget reached/);
});

test("agy PreInvocation keeps hash dedupe when the deployed core predates composeAgyDeltaGuardText", () => {
  const parent = tmpdir("agy-legacy-core-");
  const repo = path.join(parent, "app");
  fs.mkdirSync(repo, { recursive: true });
  initGitFixture(repo, "main");
  copyHarnessScripts(repo);
  fs.writeFileSync(path.join(repo, "README.md"), "# base\n");
  execFileSync("git", ["add", "README.md"], { cwd: repo });
  execFileSync("git", ["commit", "-qm", "init"], { cwd: repo });

  // Simulate an older deployed core: same exports minus the delta composer.
  const legacyGuard = Object.assign({}, guard);
  delete legacyGuard.composeAgyDeltaGuardText;

  agyGuard.handleEvent(
    { hookEventName: "SessionStart", conversationId: "legacy-1", cwd: repo },
    { findAgyPid: () => process.pid, spawnDetached: () => {} }
  );

  const transcript = path.join(parent, "transcript.jsonl");
  fs.writeFileSync(
    transcript,
    JSON.stringify({ type: "PLANNER_RESPONSE", input_tokens: 130000, cache_read_tokens: 0 }) + "\n",
    "utf8"
  );

  const pre1 = agyGuard.handleEvent(
    { hookEventName: "PreInvocation", conversationId: "legacy-1", cwd: repo, invocationNum: 1, transcriptPath: transcript },
    { findAgyPid: () => process.pid, guard: legacyGuard }
  );
  assert.match(pre1.injectSteps[0].systemMessage.systemMessage, /soft turn budget reached/);

  const pre2 = agyGuard.handleEvent(
    { hookEventName: "PreInvocation", conversationId: "legacy-1", cwd: repo, invocationNum: 2, transcriptPath: transcript },
    { findAgyPid: () => process.pid, guard: legacyGuard }
  );
  assert.deepStrictEqual(pre2, {});
});
