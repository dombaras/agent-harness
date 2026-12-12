"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");

const ROOT = path.resolve(__dirname, "..");
const guard = require(path.join(ROOT, "templates", "scripts", "qa", "context-guard-core.js"));
const runLoop = require(path.join(ROOT, "templates", "scripts", "qa", "run-loop.js"));
const agyGuard = require(
  path.join(ROOT, "templates", ".agents", "plugins", "agent-harness", "hooks", "agy-guard.js")
);

const createdDirs = [];
function tmpdir(prefix = "agy-context-guard-") {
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

test.after(() => {
  for (const dir of createdDirs) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      /* best-effort */
    }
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

// ------------------------------------------------------------------ 8. F-170 mechanical agy context cap

test("context-guard-core parses agyCap thresholds, classifies wrap-up/finalization calls, and emits runner-compatible termination messages without changing OpenCode text", () => {
  // Defaults and template parsing preserve OpenCode shapes while adding agyCap.
  const defaults = guard.parseThresholds("");
  assert.deepStrictEqual(defaults.agyCap, {
    agy_wrap_up_tokens: 160000,
    agy_hard_terminate_tokens: 190000,
    agy_wrap_up_grace_turns: 4,
  });
  const fromTpl = guard.parseThresholds(
    fs.readFileSync(path.join(ROOT, "templates", ".agents", "memory", "orchestration.md"), "utf8")
  );
  assert.deepStrictEqual(fromTpl.agyCap, guard.DEFAULT_AGY_CAP);
  assert.strictEqual(guard.bandText("hard"), guard.BAND_TEXT.hard);
  assert.strictEqual(guard.bandText("hard", { runtime: "opencode" }), guard.BAND_TEXT.hard);
  assert.match(guard.bandText("hard", { runtime: "agy" }), /\/compact/);
  assert.doesNotMatch(guard.BAND_TEXT.hard, /\/compact/);

  // Retuning agyCap with K suffix, plain integer, or intervene fallback.
  const custom = guard.parseThresholds(
    "| `agy_wrap_up_tokens` | 150K | wrap |\n| `agy_hard_terminate_tokens` | 185000 | hard |\n| `agy_wrap_up_grace_turns` | 2 | grace |\n"
  );
  assert.deepStrictEqual(custom.agyCap, {
    agy_wrap_up_tokens: 150000,
    agy_hard_terminate_tokens: 185000,
    agy_wrap_up_grace_turns: 2,
  });
  const fromIntervene = guard.parseThresholds("| intervene | 140K | int |\n");
  assert.strictEqual(fromIntervene.agyCap.agy_wrap_up_tokens, 140000);
  assert.strictEqual(fromIntervene.agyCap.agy_hard_terminate_tokens, 190000);

  // Kill-switch aliases.
  assert.strictEqual(guard.agyContextCapEnabled({}), true);
  assert.strictEqual(guard.agyContextCapEnabled({ AGENT_AGY_CONTEXT_CAP: "0" }), false);
  assert.strictEqual(guard.agyContextCapEnabled({ AGENT_AGY_HARD_CAP: "0" }), false);

  // Finalization and wrap-up allowlist + negative smuggling/traversal fixtures.
  assert.strictEqual(guard.isAgyFinalizationCommand("npm run finalize -- --feature F-170"), true);
  assert.strictEqual(guard.isAgyFinalizationCommand("cd /tmp/wt && node scripts/finalize.js --feature F-170"), true);
  assert.strictEqual(guard.isAgyFinalizationCommand("npm run finalize && rm -rf /"), false);
  assert.strictEqual(guard.isAgyFinalizationCommand("npm run finalize > src/pwn.js"), false);
  assert.strictEqual(guard.isAgyFinalizationCommand("npm test"), false);

  const opts = { repoRoot: "/tmp/repo", tokens: 165000, wrapUpTokens: 160000, feature: "F-170" };
  assert.strictEqual(guard.isAgyWrapUpToolCall("update_steps", {}, opts).allow, true);
  assert.strictEqual(guard.isAgyWrapUpToolCall("ask_question", {}, opts).allow, true);
  assert.strictEqual(guard.isAgyWrapUpToolCall("edit_file", { Path: ".agents/handoffs/F-170.md" }, opts).allow, true);
  assert.strictEqual(guard.isAgyWrapUpToolCall("read_file", { Path: "/tmp/wt/.agents/handoffs/F-170.md" }, opts).allow, true);
  assert.strictEqual(
    guard.isAgyWrapUpToolCall("run_command", { CommandLine: "node scripts/checkpoint.js write --feature F-170 --next 'a && b'" }, opts).allow,
    true
  );
  const finCall = guard.isAgyWrapUpToolCall("run_command", { CommandLine: "cd /tmp/wt && npm run finalize -- --feature F-170" }, opts);
  assert.strictEqual(finCall.allow, true);
  assert.strictEqual(finCall.finalizing, true);
  assert.strictEqual(guard.isAgyWrapUpToolCall("run_command", { CommandLine: "git -C /tmp/wt status --short" }, opts).allow, true);
  assert.strictEqual(guard.isAgyWrapUpToolCall("run_command", { CommandLine: "node scripts/serve.js stop-all" }, opts).allow, true);

  // Blocked non-wrap-up actions and smuggling attempts.
  assert.strictEqual(guard.isAgyWrapUpToolCall("edit_file", { Path: "src/app.js" }, opts).allow, false);
  assert.strictEqual(guard.isAgyWrapUpToolCall("edit_file", { Path: ".agents/handoffs/../../src/app.js" }, opts).allow, false);
  assert.strictEqual(guard.isAgyWrapUpToolCall("read_file", { Path: "src/app.js" }, opts).allow, false);
  assert.strictEqual(guard.isAgyWrapUpToolCall("invoke_subagent", { TypeName: "research" }, opts).allow, false);
  assert.strictEqual(guard.isAgyWrapUpToolCall("run_workflow", { ScriptPath: "x.py" }, opts).allow, false);
  assert.strictEqual(guard.isAgyWrapUpToolCall("run_command", { CommandLine: "npm test" }, opts).allow, false);
  assert.strictEqual(guard.isAgyWrapUpToolCall("run_command", { CommandLine: "git status && npm test" }, opts).allow, false);
  assert.strictEqual(guard.isAgyWrapUpToolCall("run_command", { CommandLine: "git branch -D f-170" }, opts).allow, false);
  assert.strictEqual(
    guard.isAgyWrapUpToolCall("run_command", { CommandLine: "node -e 'process.exit(0)' scripts/checkpoint.js" }, opts).allow,
    false
  );

  // Termination message classifies as contextOverflow (NOT technicalFailure) in run-loop-core.
  const termMsg = guard.agyCapTerminateMessage({
    feature: "F-170",
    reason: "hard-token-ceiling",
    tokens: 194000,
    hardTokens: 190000,
    checkpointWritten: true,
  });
  assert.match(termMsg, /CONTEXT CAP/);
  assert.match(termMsg, /token budget exceeded/i);
  assert.match(termMsg, /\/compact/);
  assert.match(termMsg, /F-170/);
  const fakeStream = JSON.stringify({
    event: "result",
    result: { conversation_id: "cap-1", status: "TERMINAL_CUSTOM_HOOK", error: termMsg },
  });
  const cls = runLoop.classifyAgyPhaseResult({ stdout: fakeStream, stderr: "", exitCode: 1 });
  assert.strictEqual(cls.contextOverflow, true);
  assert.strictEqual(cls.technicalFailure, false);

  // State round-trip preserves F-170 cap fields.
  const st = guard.createSessionState();
  st.capWrapUpActive = true;
  st.capWrapUpTurns = 3;
  st.capFinalizing = true;
  st.lastCompactedStep = 51;
  const rt = guard.deserializeSessionState(JSON.parse(JSON.stringify(guard.serializeSessionState(st))));
  assert.strictEqual(rt.capWrapUpActive, true);
  assert.strictEqual(rt.capWrapUpTurns, 3);
  assert.strictEqual(rt.capFinalizing, true);
  assert.strictEqual(rt.lastCompactedStep, 51);
});

test("agy-guard enforces Stage 1 PreToolUse wrap-up gate, Stage 2 PreInvocation terminate + fallback checkpoint + context-resume, /compact CHECKPOINT recovery, finalization carve-out, and kill switch", () => {
  const parent = tmpdir("agy-cap-e2e-");
  const mainRepo = path.join(parent, "app");
  const wtRepo = path.join(parent, ".worktrees", "app", "f-170");
  fs.mkdirSync(mainRepo, { recursive: true });
  initGitFixture(mainRepo, "main");
  copyHarnessScripts(mainRepo);
  fs.writeFileSync(path.join(mainRepo, "README.md"), "# base\n");
  execFileSync("git", ["add", "README.md"], { cwd: mainRepo });
  execFileSync("git", ["commit", "-qm", "init"], { cwd: mainRepo });
  execFileSync("git", ["worktree", "add", "-q", "-b", "f-170", wtRepo], { cwd: mainRepo });
  copyHarnessScripts(wtRepo);

  const transcript = path.join(parent, "transcript.jsonl");
  const appendLine = (obj) => fs.appendFileSync(transcript, JSON.stringify(obj) + "\n", "utf8");

  agyGuard.handleEvent(
    { hookEventName: "SessionStart", conversationId: "cap-s1", cwd: wtRepo },
    { findAgyPid: () => process.pid, spawnDetached: () => {} }
  );

  // 1. Cross 165K -> enters Stage 1 wrap-up mode (no terminate yet).
  appendLine({ step_index: 10, type: "PLANNER_RESPONSE", input_tokens: 165000, cache_read_tokens: 0 });
  const preWrap = agyGuard.handleEvent(
    { hookEventName: "PreInvocation", conversationId: "cap-s1", cwd: wtRepo, invocationNum: 1, transcriptPath: transcript },
    { findAgyPid: () => process.pid }
  );
  assert.strictEqual(preWrap.terminationBehavior, undefined);
  assert.match(preWrap.injectSteps[0].systemMessage.systemMessage, /wrap-up gate active/);

  // Non-wrap-up tools are denied in PreToolUse.
  const denyEdit = agyGuard.handleEvent(
    { hookEventName: "PreToolUse", conversationId: "cap-s1", cwd: wtRepo, toolCall: { name: "edit_file", args: { Path: path.join(wtRepo, "src", "foo.js") } } },
    { findAgyPid: () => process.pid }
  );
  assert.strictEqual(denyEdit.decision, "deny");
  assert.match(denyEdit.reason, /CONTEXT CAP — wrap-up gate active/);

  const denySub = agyGuard.handleEvent(
    { hookEventName: "PreToolUse", conversationId: "cap-s1", cwd: wtRepo, toolCall: { name: "invoke_subagent", args: { TypeName: "research" } } },
    { findAgyPid: () => process.pid }
  );
  assert.strictEqual(denySub.decision, "deny");

  const denyCmd = agyGuard.handleEvent(
    { hookEventName: "PreToolUse", conversationId: "cap-s1", cwd: wtRepo, toolCall: { name: "run_command", args: { CommandLine: "npm test" } } },
    { findAgyPid: () => process.pid }
  );
  assert.strictEqual(denyCmd.decision, "deny");

  // Wrap-up tools (update_steps, checkpoint.js, handoff edit, git status) are allowed.
  const allowSteps = agyGuard.handleEvent(
    { hookEventName: "PreToolUse", conversationId: "cap-s1", cwd: wtRepo, toolCall: { name: "update_steps", args: { steps: [] } } },
    { findAgyPid: () => process.pid }
  );
  assert.deepStrictEqual(allowSteps, { decision: "allow" });

  const allowCkpt = agyGuard.handleEvent(
    { hookEventName: "PreToolUse", conversationId: "cap-s1", cwd: wtRepo, toolCall: { name: "run_command", args: { CommandLine: "node scripts/checkpoint.js write --feature F-170 --next 'compact'" } } },
    { findAgyPid: () => process.pid }
  );
  assert.deepStrictEqual(allowCkpt, { decision: "allow" });

  const allowHandoff = agyGuard.handleEvent(
    { hookEventName: "PreToolUse", conversationId: "cap-s1", cwd: wtRepo, toolCall: { name: "edit_file", args: { Path: path.join(wtRepo, ".agents", "handoffs", "F-170.md") } } },
    { findAgyPid: () => process.pid }
  );
  assert.deepStrictEqual(allowHandoff, { decision: "allow" });

  // Kill switch bypasses Stage 1 deny cleanly.
  const bypassEdit = agyGuard.handleEvent(
    { hookEventName: "PreToolUse", conversationId: "cap-s1", cwd: wtRepo, toolCall: { name: "edit_file", args: { Path: path.join(wtRepo, "src", "foo.js") } } },
    { findAgyPid: () => process.pid, env: { AGENT_AGY_CONTEXT_CAP: "0" } }
  );
  assert.deepStrictEqual(bypassEdit, { decision: "allow" });

  // 2. Crossing 195K triggers Stage 2 hard terminate with strict protojson, fallback checkpoint, and context-resume.json.
  appendLine({ step_index: 15, type: "PLANNER_RESPONSE", input_tokens: 195000, cache_read_tokens: 0 });
  const preTerm = agyGuard.handleEvent(
    { hookEventName: "PreInvocation", conversationId: "cap-s1", cwd: wtRepo, invocationNum: 2, transcriptPath: transcript },
    { findAgyPid: () => process.pid }
  );
  assert.deepStrictEqual(Object.keys(preTerm).sort(), ["injectSteps", "terminationBehavior"]);
  assert.strictEqual(preTerm.terminationBehavior, "terminate");
  assert.strictEqual(preTerm.injectSteps.length, 1);
  assert.deepStrictEqual(Object.keys(preTerm.injectSteps[0]), ["errorMessage"]);
  assert.deepStrictEqual(Object.keys(preTerm.injectSteps[0].errorMessage), ["userMessage"]);
  assert.match(preTerm.injectSteps[0].errorMessage.userMessage, /CONTEXT CAP — token budget exceeded/);
  assert.match(preTerm.injectSteps[0].errorMessage.userMessage, /\/compact/);
  assert.ok(fs.existsSync(path.join(wtRepo, ".agents", "handoffs", "F-170.md")), "fallback checkpoint written on terminate");
  assert.ok(fs.existsSync(path.join(wtRepo, ".agents", "context-resume.json")), "context-resume.json armed on terminate");

  // 3. `/compact` appends a CHECKPOINT step -> readLatestTranscriptTokens + PreInvocation reset cap immediately without lockout!
  appendLine({
    step_index: 16,
    type: "CHECKPOINT",
    input_tokens: 195000,
    cache_read_tokens: 0,
    output_tokens: 4100,
    content: "# Resuming from a compaction\n",
  });
  const afterCompact = agyGuard.handleEvent(
    { hookEventName: "PreInvocation", conversationId: "cap-s1", cwd: wtRepo, invocationNum: 3, transcriptPath: transcript },
    { findAgyPid: () => process.pid }
  );
  assert.deepStrictEqual(afterCompact, {});
  const editAfterCompact = agyGuard.handleEvent(
    { hookEventName: "PreToolUse", conversationId: "cap-s1", cwd: wtRepo, toolCall: { name: "edit_file", args: { Path: path.join(wtRepo, "src", "foo.js") } } },
    { findAgyPid: () => process.pid }
  );
  assert.deepStrictEqual(editAfterCompact, { decision: "allow" });

  // 4. Grace-turn exhaustion (5th turn at 165K) triggers Stage 2 terminate; finalization carve-out prevents termination.
  const transcript2 = path.join(parent, "transcript2.jsonl");
  fs.writeFileSync(
    transcript2,
    JSON.stringify({ step_index: 1, type: "PLANNER_RESPONSE", input_tokens: 165000, cache_read_tokens: 0 }) + "\n",
    "utf8"
  );
  agyGuard.handleEvent(
    { hookEventName: "SessionStart", conversationId: "cap-s2", cwd: wtRepo },
    { findAgyPid: () => process.pid, spawnDetached: () => {} }
  );
  for (let i = 1; i <= 4; i++) {
    const r = agyGuard.handleEvent(
      { hookEventName: "PreInvocation", conversationId: "cap-s2", cwd: wtRepo, invocationNum: i, transcriptPath: transcript2 },
      { findAgyPid: () => process.pid }
    );
    assert.strictEqual(r.terminationBehavior, undefined, `grace turn ${i} stays in wrap-up`);
  }
  const graceTerm = agyGuard.handleEvent(
    { hookEventName: "PreInvocation", conversationId: "cap-s2", cwd: wtRepo, invocationNum: 5, transcriptPath: transcript2 },
    { findAgyPid: () => process.pid }
  );
  assert.strictEqual(graceTerm.terminationBehavior, "terminate");
  assert.match(graceTerm.injectSteps[0].errorMessage.userMessage, /wrap-up turns/i);

  // Finalization carve-out protects a finalizing session even at 195K.
  agyGuard.handleEvent(
    { hookEventName: "SessionStart", conversationId: "cap-fin", cwd: wtRepo },
    { findAgyPid: () => process.pid, spawnDetached: () => {} }
  );
  const finAllow = agyGuard.handleEvent(
    { hookEventName: "PreToolUse", conversationId: "cap-fin", cwd: wtRepo, toolCall: { name: "run_command", args: { CommandLine: "npm run finalize -- --feature F-170" } } },
    { findAgyPid: () => process.pid }
  );
  assert.deepStrictEqual(finAllow, { decision: "allow" });
  const transcriptFin = path.join(parent, "transcript-fin.jsonl");
  fs.writeFileSync(
    transcriptFin,
    JSON.stringify({ step_index: 2, type: "PLANNER_RESPONSE", input_tokens: 196000, cache_read_tokens: 0 }) + "\n",
    "utf8"
  );
  const finPre = agyGuard.handleEvent(
    { hookEventName: "PreInvocation", conversationId: "cap-fin", cwd: wtRepo, invocationNum: 1, transcriptPath: transcriptFin },
    { findAgyPid: () => process.pid }
  );
  assert.strictEqual(finPre.terminationBehavior, undefined, "finalizing session is never terminated mid-finalize");

  const events = fs.readFileSync(path.join(wtRepo, ".agents", "guard-events.jsonl"), "utf8");
  for (const kind of ["context-cap-wrapup", "context-cap-deny", "context-cap-terminate", "context-compact-reset"]) {
    assert.match(events, new RegExp(`"kind":"${kind}"`), `guard-events recorded ${kind}`);
  }
});
