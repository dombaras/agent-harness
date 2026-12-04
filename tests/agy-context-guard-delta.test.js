"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");

const ROOT = path.resolve(__dirname, "..");
const guard = require(path.join(ROOT, "templates", "scripts", "qa", "context-guard-core.js"));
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
