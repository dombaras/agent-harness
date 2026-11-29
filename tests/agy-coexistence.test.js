"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync, spawnSync } = require("child_process");

const ROOT = path.resolve(__dirname, "..");
const h = require(path.join(ROOT, "bin", "agent-harness.js"));
const leaseLib = require(path.join(ROOT, "templates", "scripts", "qa", "lease-lib.js"));
const agySettings = require(path.join(ROOT, "templates", "scripts", "qa", "agy-settings-merge.js"));
const agyGuard = require(
  path.join(ROOT, "templates", ".agents", "plugins", "agent-harness", "hooks", "agy-guard.js")
);
const backlog = require(path.join(ROOT, "templates", "scripts", "backlog.js"));

const createdDirs = [];
function tmpdir(prefix = "agy-coex-") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  createdDirs.push(dir);
  return dir;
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

// ------------------------------------------------------------------ 1. lease-lib explicit PID

test("lease-lib explicit meta.pid records real birthToken, dead PID reports dead, and touchLease forwards meta.pid", () => {
  const root = tmpdir("agy-lease-");
  const rec = leaseLib.writeLease(root, "agy_test", { pid: process.pid, runtime: "agy" });
  assert.strictEqual(rec.pid, process.pid);
  assert.strictEqual(rec.runtime, "agy");
  const expectedTok = leaseLib.birthToken(process.pid);
  assert.strictEqual(rec.bootId, expectedTok.bootId);
  assert.strictEqual(rec.procStart, expectedTok.procStart);
  assert.deepStrictEqual(leaseLib.leaseStatus(rec), { live: true, reason: "live" });

  // Spawn a trivial child that exits immediately so we have a guaranteed dead PID.
  const child = spawnSync(process.execPath, ["-e", "process.exit(0)"]);
  assert.ok(Number.isInteger(child.pid) && child.pid > 0, "got real dead pid");
  const deadRec = leaseLib.writeLease(root, "agy_dead", { pid: child.pid, runtime: "agy" });
  assert.strictEqual(deadRec.pid, child.pid);
  assert.deepStrictEqual(leaseLib.leaseStatus(deadRec), { live: false, reason: "dead" });

  // touchLease re-creates a missing lease forwarding meta.pid + meta.runtime.
  leaseLib.touchLease(root, "agy_recreated", { pid: process.pid, runtime: "agy" });
  const recreated = JSON.parse(
    fs.readFileSync(path.join(leaseLib.leaseDir(root), "agy_recreated.json"), "utf8")
  );
  assert.strictEqual(recreated.pid, process.pid);
  assert.strictEqual(recreated.runtime, "agy");
  assert.strictEqual(recreated.procStart, expectedTok.procStart);
  assert.strictEqual(leaseLib.leaseStatus(recreated).live, true);
});

// ------------------------------------------------------------------ 2. agy-settings-merge

test("agy-settings-merge sets default model, resolves aliases, preserves user settings, stays idempotent, and passes audit", () => {
  assert.strictEqual(agySettings.DEFAULT_AGY_MODEL, "Orchestrator (Neon)");
  // agy 1.5.x rejects globs at sandbox init; managed denies must be plain paths.
  assert.ok(
    agySettings.MANAGED_DENY.every((rule) => !rule.includes("*")),
    "MANAGED_DENY must contain zero globs"
  );
  assert.ok(agySettings.LEGACY_MANAGED_DENY.every((rule) => rule.includes("*")));
  assert.strictEqual(agySettings.resolveAgyModel(""), "Orchestrator (Neon)");
  assert.strictEqual(agySettings.resolveAgyModel("default"), "Orchestrator (Neon)");
  assert.strictEqual(agySettings.resolveAgyModel("orchestrator"), "Orchestrator (Neon)");
  assert.strictEqual(agySettings.resolveAgyModel("fast"), "gemini-4-hydrogen-high");
  assert.strictEqual(agySettings.resolveAgyModel("coder"), "gemini-4-hydrogen-high");
  assert.strictEqual(agySettings.resolveAgyModel("neon"), "gemini-4-neon-high");
  assert.strictEqual(agySettings.resolveAgyModel("architect"), "Orchestrator (Carbon)");
  assert.strictEqual(agySettings.resolveAgyModel("pro"), "Orchestrator (Carbon)");
  assert.strictEqual(agySettings.resolveAgyModel("carbon"), "gemini-4-carbon-high");
  assert.strictEqual(agySettings.resolveAgyModel("xhigh"), "gemini-4-neon-xhigh");
  assert.strictEqual(agySettings.resolveAgyModel("flash"), "gemini-4-hydrogen-medium");
  assert.strictEqual(agySettings.resolveAgyModel("sonnet"), "claude-sonnet-5-5-high");
  assert.strictEqual(agySettings.resolveAgyModel("opus"), "claude-opus-5-5-high");
  assert.strictEqual(agySettings.resolveAgyModel("claude-opus-5-5-high"), "claude-opus-5-5-high");

  // Empty settings fail audit before merge.
  const beforeAudit = agySettings.auditAgySettings({});
  assert.strictEqual(beforeAudit.ok, false);
  assert.strictEqual(beforeAudit.model, null);
  assert.strictEqual(beforeAudit.missingDeny.length, agySettings.MANAGED_DENY.length);

  // Merge preserves trustedWorkspaces + custom rules, sets default model when unset.
  const existing = {
    trustedWorkspaces: ["/home/dev/project"],
    permissions: {
      allow: ["command(custom-tool)"],
      ask: ["command(*)"],
      deny: ["read_file(.secret)"],
    },
  };
  const first = agySettings.mergeAgySettings(existing);
  assert.strictEqual(first.changed, true);
  assert.strictEqual(first.model, "Orchestrator (Neon)");
  assert.deepStrictEqual(first.merged.trustedWorkspaces, ["/home/dev/project"]);
  assert.deepStrictEqual(first.merged.permissions.ask, ["command(*)"]);
  assert.ok(first.merged.permissions.allow.includes("command(custom-tool)"));
  assert.ok(first.merged.permissions.deny.includes("read_file(.secret)"));
  assert.strictEqual(first.addedAllow.length, agySettings.MANAGED_ALLOW.length);
  assert.strictEqual(first.addedDeny.length, agySettings.MANAGED_DENY.length);

  // Audit passes after merge.
  const afterAudit = agySettings.auditAgySettings(first.merged);
  assert.strictEqual(afterAudit.ok, true);
  assert.strictEqual(afterAudit.fullyManaged, true);
  assert.strictEqual(afterAudit.model, "Orchestrator (Neon)");

  // Second merge is a strict no-op (idempotent).
  const second = agySettings.mergeAgySettings(first.merged);
  assert.strictEqual(second.changed, false);
  assert.strictEqual(second.addedAllow.length, 0);
  assert.strictEqual(second.addedDeny.length, 0);

  // Existing user model is preserved unless explicit opts.model is passed.
  const custom = { model: "claude-sonnet-5-5-high", permissions: first.merged.permissions };
  const kept = agySettings.mergeAgySettings(custom);
  assert.strictEqual(kept.model, "claude-sonnet-5-5-high");
  assert.strictEqual(kept.modelChanged, false);

  const overridden = agySettings.mergeAgySettings(custom, { model: "architect" });
  assert.strictEqual(overridden.model, "Orchestrator (Carbon)");
  assert.strictEqual(overridden.modelChanged, true);

  // 0.7.0/0.7.1 wrote glob-shaped managed denies and 0.7.0-0.7.2 wrote the
  // legacy `gemini-pro-orchestrator-neon` slug. Re-running install-global
  // strips those managed strings and migrates the retired slug without
  // touching user rules or custom user models.
  const legacy = {
    model: "gemini-pro-orchestrator-neon",
    permissions: {
      allow: agySettings.MANAGED_ALLOW.slice(),
      deny: [
        ...agySettings.LEGACY_MANAGED_DENY,
        "read_file(/srv/user-secrets/*)",
        "command(custom-block)",
      ],
    },
  };
  const legacyAudit = agySettings.auditAgySettings(legacy);
  assert.strictEqual(legacyAudit.ok, false);
  assert.strictEqual(legacyAudit.legacyDeny.length, agySettings.LEGACY_MANAGED_DENY.length);
  assert.deepStrictEqual(legacyAudit.legacyModel, {
    from: "gemini-pro-orchestrator-neon",
    to: "Orchestrator (Neon)",
  });

  const healed = agySettings.mergeAgySettings(legacy);
  assert.strictEqual(healed.changed, true);
  assert.strictEqual(healed.model, "Orchestrator (Neon)");
  assert.deepStrictEqual(healed.migratedModel, {
    from: "gemini-pro-orchestrator-neon",
    to: "Orchestrator (Neon)",
  });
  assert.strictEqual(healed.migratedDeny.length, agySettings.LEGACY_MANAGED_DENY.length);
  assert.ok(healed.merged.permissions.deny.includes("read_file(/srv/user-secrets/*)"));
  assert.ok(healed.merged.permissions.deny.includes("command(custom-block)"));
  for (const rule of agySettings.LEGACY_MANAGED_DENY) {
    assert.ok(!healed.merged.permissions.deny.includes(rule), `migrated legacy ${rule}`);
  }
  for (const rule of agySettings.MANAGED_DENY) {
    assert.ok(healed.merged.permissions.deny.includes(rule), `added ${rule}`);
  }
  assert.strictEqual(agySettings.auditAgySettings(healed.merged).ok, true);
  assert.strictEqual(agySettings.mergeAgySettings(healed.merged).changed, false);

  // statusLine chaining helpers + idempotent wrapping + auditAgySettings reporting.
  const baseCmd = "node /opt/harness/contrib/agy-global/statusline.js";
  assert.strictEqual(agySettings.isHarnessStatusLineCommand(baseCmd), true);
  assert.strictEqual(agySettings.isHarnessStatusLineCommand("/home/user/.antigravity/statusline.sh"), false);
  assert.strictEqual(agySettings.shellQuoteArg("/usr/local/bin/my-bar"), "/usr/local/bin/my-bar");
  assert.strictEqual(agySettings.shellQuoteArg("/opt/my bar.sh --flag"), "'/opt/my bar.sh --flag'");

  const builtSimple = agySettings.buildWrappedStatusLineCommand(baseCmd, "/usr/local/bin/my-bar");
  assert.strictEqual(builtSimple, `${baseCmd} --wrap /usr/local/bin/my-bar`);
  assert.strictEqual(agySettings.extractWrappedStatusLine(builtSimple), "/usr/local/bin/my-bar");

  const builtSpaced = agySettings.buildWrappedStatusLineCommand(baseCmd, "/opt/my bar.sh --flag");
  assert.strictEqual(agySettings.extractWrappedStatusLine(builtSpaced), "/opt/my bar.sh --flag");

  // Wrapping an existing custom statusLine is idempotent on subsequent merges.
  const customStatusDoc = {
    model: "Orchestrator (Neon)",
    permissions: first.merged.permissions,
    statusLine: { type: "command", command: "/opt/my bar.sh --flag", enabled: true },
  };
  const wrappedOnce = agySettings.mergeAgySettings(customStatusDoc, { statusLineCommand: baseCmd });
  assert.strictEqual(wrappedOnce.statusLineChanged, true);
  assert.strictEqual(wrappedOnce.wrappedStatusLine, "/opt/my bar.sh --flag");
  assert.strictEqual(wrappedOnce.merged.statusLine.command, builtSpaced);
  assert.strictEqual(wrappedOnce.merged.statusLine.stack_with_default, true);

  const wrappedTwice = agySettings.mergeAgySettings(wrappedOnce.merged, { statusLineCommand: baseCmd });
  assert.strictEqual(wrappedTwice.changed, false);
  assert.strictEqual(wrappedTwice.statusLineChanged, false);

  // Upgrading harness statusline path preserves the inner wrapped command.
  const upgradedCmd = "node /srv/new-harness/contrib/agy-global/statusline.js";
  const upgraded = agySettings.mergeAgySettings(wrappedOnce.merged, { statusLineCommand: upgradedCmd });
  assert.strictEqual(upgraded.statusLineChanged, true);
  assert.strictEqual(upgraded.wrappedStatusLine, "/opt/my bar.sh --flag");
  assert.strictEqual(
    agySettings.extractWrappedStatusLine(upgraded.merged.statusLine.command),
    "/opt/my bar.sh --flag"
  );

  // Respects enabled: false unless forceStatusLine is passed.
  const disabledDoc = {
    model: "Orchestrator (Neon)",
    permissions: first.merged.permissions,
    statusLine: { type: "command", command: "/usr/local/bin/my-bar", enabled: false },
  };
  const keptDisabled = agySettings.mergeAgySettings(disabledDoc, { statusLineCommand: baseCmd });
  assert.strictEqual(keptDisabled.statusLineChanged, false);
  assert.strictEqual(keptDisabled.merged.statusLine.enabled, false);

  const forcedReset = agySettings.mergeAgySettings(wrappedOnce.merged, {
    statusLineCommand: baseCmd,
    forceStatusLine: true,
  });
  assert.strictEqual(forcedReset.statusLineChanged, true);
  assert.strictEqual(forcedReset.merged.statusLine.command, baseCmd);

  // auditAgySettings distinguishes wrapped, unwrapped custom, and plain harness badge.
  const unwrappedAudit = agySettings.auditAgySettings(customStatusDoc);
  assert.strictEqual(unwrappedAudit.harnessBadge, false);
  assert.strictEqual(unwrappedAudit.customStatusLineUnwrapped, true);
  assert.strictEqual(unwrappedAudit.wrappedStatusLine, null);

  const wrappedAudit = agySettings.auditAgySettings(wrappedOnce.merged);
  assert.strictEqual(wrappedAudit.harnessBadge, true);
  assert.strictEqual(wrappedAudit.customStatusLineUnwrapped, false);
  assert.strictEqual(wrappedAudit.wrappedStatusLine, "/opt/my bar.sh --flag");
});

// ------------------------------------------------------------------ 3. agy-guard.js hook contract

function initGitFixture(dir, branch = "main") {
  execFileSync("git", ["init", "-q", "-b", branch], { cwd: dir });
  execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: dir });
  execFileSync("git", ["config", "user.name", "Test"], { cwd: dir });
}

test("agy-guard handles SessionStart, PreToolUse deny/defer, Stop reap, and stdin/stdout hook spawn", () => {
  const repo = tmpdir("agy-guard-main-");
  initGitFixture(repo, "main");
  fs.mkdirSync(path.join(repo, "scripts", "qa"), { recursive: true });
  fs.copyFileSync(
    path.join(ROOT, "templates", "scripts", "qa", "lease-lib.js"),
    path.join(repo, "scripts", "qa", "lease-lib.js")
  );
  fs.copyFileSync(
    path.join(ROOT, "templates", "scripts", "qa", "context-guard-core.js"),
    path.join(repo, "scripts", "qa", "context-guard-core.js")
  );
  fs.copyFileSync(
    path.join(ROOT, "templates", "scripts", "qa", "outline-lib.js"),
    path.join(repo, "scripts", "qa", "outline-lib.js")
  );
  fs.writeFileSync(
    path.join(repo, "scripts", "orient.js"),
    'process.stdout.write("ORIENT BRIEF: main @ main\\n");\n',
    "utf8"
  );
  fs.writeFileSync(
    path.join(repo, "scripts", "checkpoint.js"),
    'process.stdout.write("CKPT: feature F-083 resumed\\n");\n',
    "utf8"
  );
  fs.writeFileSync(path.join(repo, "scripts", "serve.js"), "// stub serve\n", "utf8");
  fs.writeFileSync(
    path.join(repo, ".harness.json"),
    JSON.stringify({ version: "0.7.0", files: { "scripts/orient.js": "abc" } }),
    "utf8"
  );

  // SessionStart writes lease + injects orient brief.
  const startRes = agyGuard.handleEvent(
    { hookEventName: "SessionStart", conversationId: "conv-123", cwd: repo },
    { findAgyPid: () => process.pid }
  );
  const leasePath = path.join(repo, ".serve", "sessions", "agy_conv-123.json");
  assert.ok(fs.existsSync(leasePath), "SessionStart wrote agy_<id>.json lease");
  const leaseRec = JSON.parse(fs.readFileSync(leasePath, "utf8"));
  assert.strictEqual(leaseRec.pid, process.pid);
  assert.strictEqual(leaseRec.runtime, "agy");
  assert.match(startRes.injectSteps[0].systemMessage.systemMessage, /ORIENT BRIEF: main @ main/);

  // PreToolUse denies pkill -f, sudo, credential reads/writes, main code edits, and harness-owned edits.
  const pkillRes = agyGuard.handleEvent(
    {
      hookEventName: "PreToolUse",
      conversationId: "conv-123",
      cwd: repo,
      toolCall: { name: "run_command", args: { CommandLine: "pkill -f next-server" } },
    },
    { findAgyPid: () => process.pid }
  );
  assert.strictEqual(pkillRes.decision, "deny");
  assert.match(pkillRes.reason, /pkill -f/);

  const sudoRes = agyGuard.handleEvent(
    {
      hookEventName: "PreToolUse",
      conversationId: "conv-123",
      cwd: repo,
      toolCall: { name: "run_command", args: { CommandLine: "sudo rm -rf /tmp/x" } },
    },
    { findAgyPid: () => process.pid }
  );
  assert.strictEqual(sudoRes.decision, "deny");
  assert.match(sudoRes.reason, /sudo/);

  const credCmdRes = agyGuard.handleEvent(
    {
      hookEventName: "PreToolUse",
      conversationId: "conv-123",
      cwd: repo,
      toolCall: { name: "run_command", args: { CommandLine: "cat ~/.ssh/id_rsa" } },
    },
    { findAgyPid: () => process.pid }
  );
  assert.strictEqual(credCmdRes.decision, "deny");

  const credReadRes = agyGuard.handleEvent(
    {
      hookEventName: "PreToolUse",
      conversationId: "conv-123",
      cwd: repo,
      toolCall: { name: "read_file", args: { Path: "~/.gemini/antigravity-cli/antigravity-oauth-token" } },
    },
    { findAgyPid: () => process.pid }
  );
  assert.strictEqual(credReadRes.decision, "deny");

  const credWriteRes = agyGuard.handleEvent(
    {
      hookEventName: "PreToolUse",
      conversationId: "conv-123",
      cwd: repo,
      toolCall: { name: "write_file", args: { Path: "/etc/hosts" } },
    },
    { findAgyPid: () => process.pid }
  );
  assert.strictEqual(credWriteRes.decision, "deny");

  const harnessOwnedRes = agyGuard.handleEvent(
    {
      hookEventName: "PreToolUse",
      conversationId: "conv-123",
      cwd: repo,
      toolCall: { name: "edit_file", args: { Path: path.join(repo, "scripts", "orient.js") } },
    },
    { findAgyPid: () => process.pid }
  );
  assert.strictEqual(harnessOwnedRes.decision, "deny");
  assert.match(harnessOwnedRes.reason, /harness-owned/);

  const mainCodeRes = agyGuard.handleEvent(
    {
      hookEventName: "PreToolUse",
      conversationId: "conv-123",
      cwd: repo,
      toolCall: { name: "edit_file", args: { Path: path.join(repo, "src", "app.ts") } },
    },
    { findAgyPid: () => process.pid }
  );
  assert.strictEqual(mainCodeRes.decision, "deny");
  assert.match(mainCodeRes.reason, /MAIN checkout/);

  const mainCmdRes = agyGuard.handleEvent(
    {
      hookEventName: "PreToolUse",
      conversationId: "conv-123",
      cwd: repo,
      toolCall: { name: "run_command", args: { CommandLine: "git commit -m 'wip'" } },
    },
    { findAgyPid: () => process.pid }
  );
  assert.strictEqual(mainCmdRes.decision, "deny");
  assert.match(mainCmdRes.reason, /MAIN checkout/);

  // Allowed calls must return the explicit allow `agy`'s protojson contract
  // requires; an empty object is treated as deny with an empty reason.
  const safeCmdRes = agyGuard.handleEvent(
    {
      hookEventName: "PreToolUse",
      conversationId: "conv-123",
      cwd: repo,
      toolCall: { name: "run_command", args: { CommandLine: "git status" } },
    },
    { findAgyPid: () => process.pid }
  );
  assert.deepStrictEqual(safeCmdRes, { decision: "allow" });

  const safeDocRes = agyGuard.handleEvent(
    {
      hookEventName: "PreToolUse",
      conversationId: "conv-123",
      cwd: repo,
      toolCall: { name: "edit_file", args: { Path: path.join(repo, "README.md") } },
    },
    { findAgyPid: () => process.pid }
  );
  assert.deepStrictEqual(safeDocRes, { decision: "allow" });

  const safeReadRes = agyGuard.handleEvent(
    {
      hookEventName: "PreToolUse",
      conversationId: "conv-123",
      cwd: repo,
      toolCall: { name: "read_file", args: { Path: path.join(repo, "README.md") } },
    },
    { findAgyPid: () => process.pid }
  );
  assert.deepStrictEqual(safeReadRes, { decision: "allow" });

  // Linked feature worktree: SessionStart injects checkpoint AND PreToolUse allows code edits.
  fs.writeFileSync(path.join(repo, "README.md"), "# base\n");
  execFileSync("git", ["add", "README.md"], { cwd: repo });
  execFileSync("git", ["commit", "-qm", "init"], { cwd: repo });
  const wt = path.join(tmpdir("agy-wt-parent-"), "f-083");
  execFileSync("git", ["worktree", "add", "-q", "-b", "f-083", wt], { cwd: repo });
  fs.mkdirSync(path.join(wt, "scripts", "qa"), { recursive: true });
  fs.copyFileSync(
    path.join(ROOT, "templates", "scripts", "qa", "lease-lib.js"),
    path.join(wt, "scripts", "qa", "lease-lib.js")
  );
  fs.copyFileSync(
    path.join(ROOT, "templates", "scripts", "qa", "context-guard-core.js"),
    path.join(wt, "scripts", "qa", "context-guard-core.js")
  );
  fs.copyFileSync(
    path.join(ROOT, "templates", "scripts", "qa", "outline-lib.js"),
    path.join(wt, "scripts", "qa", "outline-lib.js")
  );
  fs.writeFileSync(path.join(wt, "scripts", "orient.js"), 'process.stdout.write("ORIENT WT\\n");\n');
  fs.writeFileSync(
    path.join(wt, "scripts", "checkpoint.js"),
    'process.stdout.write("CKPT F-083 RESUMED\\n");\n'
  );

  const wtStart = agyGuard.handleEvent(
    { hookEventName: "SessionStart", conversationId: "wt-1", cwd: wt },
    { findAgyPid: () => process.pid }
  );
  const wtMsg = wtStart.injectSteps[0].systemMessage.systemMessage;
  assert.match(wtMsg, /ORIENT WT/);
  assert.match(wtMsg, /CKPT F-083 RESUMED/);

  const wtEdit = agyGuard.handleEvent(
    {
      hookEventName: "PreToolUse",
      conversationId: "wt-1",
      cwd: wt,
      toolCall: { name: "edit_file", args: { Path: path.join(wt, "src", "app.ts") } },
    },
    { findAgyPid: () => process.pid }
  );
  assert.deepStrictEqual(wtEdit, { decision: "allow" }, "feature worktree code edit allows cleanly");

  // Stop runs detached serve.js reap --quiet on idle stop and warns if live serve owned by session.
  const spawned = [];
  const warnings = [];
  fs.mkdirSync(path.join(repo, ".serve"), { recursive: true });
  fs.writeFileSync(
    path.join(repo, ".serve", "dev.pid"),
    JSON.stringify({ name: "dev", pid: process.pid, sessionID: "agy_conv-123" })
  );
  const stopRes = agyGuard.handleEvent(
    { hookEventName: "Stop", conversationId: "conv-123", cwd: repo, fullyIdle: true },
    {
      spawnDetached: (cmd, args) => spawned.push({ cmd, args }),
      warn: (msg) => warnings.push(msg),
    }
  );
  assert.deepStrictEqual(stopRes, {});
  assert.strictEqual(spawned.length, 1);
  assert.deepStrictEqual(spawned[0].args.slice(-2), ["reap", "--quiet"]);
  assert.strictEqual(warnings.length, 1);
  assert.match(warnings[0], /agy_conv-123.*dev/);

  // Non-idle Stop is a no-op.
  const nonIdle = agyGuard.handleEvent(
    { hookEventName: "Stop", conversationId: "conv-123", cwd: repo, fullyIdle: false },
    { spawnDetached: () => assert.fail("must not reap on non-idle stop") }
  );
  assert.deepStrictEqual(nonIdle, {});

  // Real piped stdin/stdout spawn test of the hook script.
  const hookScript = path.join(
    ROOT,
    "templates",
    ".agents",
    "plugins",
    "agent-harness",
    "hooks",
    "agy-guard.js"
  );
  const pipedDeny = spawnSync(process.execPath, [hookScript], {
    input: JSON.stringify({
      hookEventName: "PreToolUse",
      conversationId: "pipe-1",
      cwd: repo,
      toolCall: { name: "run_command", args: { CommandLine: "pkill -f dev-server" } },
    }),
    encoding: "utf8",
  });
  assert.strictEqual(pipedDeny.status, 0, pipedDeny.stderr);
  const parsedDeny = JSON.parse(pipedDeny.stdout);
  assert.strictEqual(parsedDeny.decision, "deny");
  assert.ok(parsedDeny.reason.trim().length > 0, "deny carries a non-empty reason");

  const pipedAllow = spawnSync(process.execPath, [hookScript], {
    input: JSON.stringify({
      hookEventName: "PreToolUse",
      conversationId: "pipe-1",
      cwd: repo,
      toolCall: { name: "run_command", args: { CommandLine: "git status" } },
    }),
    encoding: "utf8",
  });
  assert.strictEqual(pipedAllow.status, 0, pipedAllow.stderr);
  assert.deepStrictEqual(JSON.parse(pipedAllow.stdout), { decision: "allow" });

  // Real agy PreToolUse shape for read_file: camelCase args + common fields.
  const pipedRead = spawnSync(process.execPath, [hookScript], {
    input: JSON.stringify({
      hookEventName: "PreToolUse",
      conversationId: "pipe-1",
      cwd: repo,
      workspacePaths: [repo],
      transcriptPath: path.join(repo, "transcript.jsonl"),
      modelName: "gemini-4-neon-high",
      stepIdx: 3,
      toolCall: { name: "read_file", args: { Path: path.join(repo, "README.md"), StartLine: 1, EndLine: 5 } },
    }),
    encoding: "utf8",
  });
  assert.strictEqual(pipedRead.status, 0, pipedRead.stderr);
  assert.deepStrictEqual(JSON.parse(pipedRead.stdout), { decision: "allow" });
});

// ------------------------------------------------------------------ 4. backlog worktree --open --agent --model

test("backlog worktree --open resolves --agent and --model aliases and rejects invalid agents", () => {
  assert.strictEqual(backlog.resolveOpenCommand({}, {}), "opencode");
  assert.strictEqual(backlog.resolveOpenCommand({ agent: "agy" }, {}), "agy");
  assert.strictEqual(
    backlog.resolveOpenCommand({ agent: "agy", model: "fast" }, {}),
    "agy --model gemini-4-hydrogen-high"
  );
  assert.strictEqual(
    backlog.resolveOpenCommand({ agent: "agy", model: "architect" }, {}),
    'agy --model "Orchestrator (Carbon)"'
  );
  assert.strictEqual(
    backlog.resolveOpenCommand({ agent: "agy", model: "default" }, {}),
    'agy --model "Orchestrator (Neon)"'
  );
  assert.strictEqual(
    backlog.resolveOpenCommand({ agent: "agy", model: "sonnet" }, {}),
    "agy --model claude-sonnet-5-5-high"
  );
  assert.strictEqual(
    backlog.resolveOpenCommand({ agent: "agy", model: "claude-opus-5-5-high" }, {}),
    "agy --model claude-opus-5-5-high"
  );
  assert.strictEqual(
    backlog.resolveOpenCommand({ agent: "opencode", model: "opencode-go/deepseek-v4.1-flash" }, {}),
    "opencode -m opencode-go/deepseek-v4.1-flash"
  );
  assert.strictEqual(
    backlog.resolveOpenCommand({}, { HARNESS_AGENT: "agy", HARNESS_AGY_MODEL: "neon" }),
    "agy --model gemini-4-neon-high"
  );

  // Precedence: --open-cmd > --agent > HARNESS_OPEN_CMD > HARNESS_AGENT > opencode
  assert.strictEqual(
    backlog.resolveOpenCommand(
      { openCmd: "custom-cli", agent: "agy", model: "fast" },
      { HARNESS_OPEN_CMD: "env-cmd", HARNESS_AGENT: "opencode" }
    ),
    "custom-cli"
  );
  assert.strictEqual(
    backlog.resolveOpenCommand(
      { agent: "agy", model: "fast" },
      { HARNESS_OPEN_CMD: "env-cmd" }
    ),
    "agy --model gemini-4-hydrogen-high"
  );
  assert.strictEqual(
    backlog.resolveOpenCommand({}, { HARNESS_OPEN_CMD: "env-cmd", HARNESS_AGENT: "agy" }),
    "env-cmd"
  );

  // Reject invalid --agent.
  assert.throws(
    () => backlog.resolveOpenCommand({ agent: "invalid-cli" }, {}),
    /invalid --agent/i
  );
});

// ------------------------------------------------------------------ 5. deploy, CLI commands, and OpenCode parity

test("deploy ships .agents/skills.json and .agents/plugins/agent-harness with checksums and OpenCode parity", async () => {
  const target = tmpdir("agy-deploy-");
  initGitFixture(target, "main");
  fs.writeFileSync(
    path.join(target, "package.json"),
    JSON.stringify({ name: "fixture-app", version: "1.0.0", scripts: {} }, null, 2) + "\n"
  );

  await h.deploy(target, {
    name: "FixtureApp",
    domain: "test domain",
    dryRun: false,
    update: false,
  });

  const expectedFiles = [
    ".agents/skills.json",
    ".agents/plugins/agent-harness/plugin.json",
    ".agents/plugins/agent-harness/hooks.json",
    ".agents/plugins/agent-harness/hooks/agy-guard.js",
    ".agents/plugins/agent-harness/rules/AGENTS.md",
    ".agents/workflows/persona_dispatch.py",
    ".agents/workflows/feature_pipeline.py",
    "scripts/qa/agy-persona-lib.js",
    "scripts/qa/agy-settings-merge.js",
  ];
  const cfg = JSON.parse(fs.readFileSync(path.join(target, ".harness.json"), "utf8"));
  for (const rel of expectedFiles) {
    assert.ok(fs.existsSync(path.join(target, rel)), `deployed ${rel}`);
    assert.ok(cfg.files[rel], `checksum recorded in .harness.json for ${rel}`);
  }

  // Validate JSON structure of skills.json, plugin.json, hooks.json.
  const skillsCfg = JSON.parse(fs.readFileSync(path.join(target, ".agents", "skills.json"), "utf8"));
  assert.deepStrictEqual(skillsCfg, { entries: [{ path: ".opencode/skills" }] });
  const pluginCfg = JSON.parse(
    fs.readFileSync(path.join(target, ".agents", "plugins", "agent-harness", "plugin.json"), "utf8")
  );
  assert.strictEqual(pluginCfg.name, "agent-harness");
  const hooksCfg = JSON.parse(
    fs.readFileSync(path.join(target, ".agents", "plugins", "agent-harness", "hooks.json"), "utf8")
  );
  assert.ok(Array.isArray(hooksCfg["agent-harness"].SessionStart));
  assert.ok(Array.isArray(hooksCfg["agent-harness"].PreToolUse));
  assert.ok(Array.isArray(hooksCfg["agent-harness"].PostToolUse));
  assert.ok(Array.isArray(hooksCfg["agent-harness"].PreInvocation));
  assert.ok(Array.isArray(hooksCfg["agent-harness"].Stop));

  // OpenCode parity gates stay 100% green on the deployed tree.
  for (const gate of [
    "scripts/qa/check-dispatch-config.js",
    "scripts/qa/check-opencode-compat.js",
    "scripts/qa/check-prefix-stability.js",
  ]) {
    const r = spawnSync(process.execPath, [path.join(target, gate)], {
      cwd: target,
      encoding: "utf8",
    });
    assert.strictEqual(r.status, 0, `${gate} failed:\n${r.stdout}\n${r.stderr}`);
  }
});

test("install-global, doctor, dogfood, and run --agent agy integrate full Antigravity CLI parity", () => {
  const work = tmpdir("agy-cli-");
  const ocDir = path.join(work, "oc-plugins");
  const agyPluginsDir = path.join(work, "agy-plugins");
  const settingsFile = path.join(work, "agy", "settings.json");
  fs.mkdirSync(path.dirname(settingsFile), { recursive: true });
  fs.writeFileSync(
    settingsFile,
    JSON.stringify({ trustedWorkspaces: ["/tmp/demo"] }, null, 2) + "\n"
  );

  const captureInstall = (flags) => {
    const out = [];
    const origLog = console.log;
    const prevCode = process.exitCode;
    console.log = (...a) => out.push(a.join(" "));
    process.exitCode = 0;
    try {
      h.installGlobal(flags);
    } finally {
      console.log = origLog;
    }
    const code = process.exitCode;
    process.exitCode = prevCode;
    return { code, out: out.join("\n") };
  };

  // Dry-run does not modify settings.json or link plugin.
  const dry = captureInstall({
    "--dir": ocDir,
    "--agy-settings": settingsFile,
    "--agy-plugins-dir": agyPluginsDir,
    "--dry-run": true,
  });
  assert.strictEqual(dry.code, 0, dry.out);
  assert.match(dry.out, /would update/);
  assert.match(dry.out, /would link/);
  assert.strictEqual(JSON.parse(fs.readFileSync(settingsFile, "utf8")).model, undefined);
  assert.ok(!fs.existsSync(path.join(agyPluginsDir, "agent-harness-freshness")));

  // Real run writes merged settings + statusLine + .bak backup + global freshness plugin symlink.
  const run1 = captureInstall({
    "--dir": ocDir,
    "--agy-settings": settingsFile,
    "--agy-plugins-dir": agyPluginsDir,
  });
  assert.strictEqual(run1.code, 0, run1.out);
  assert.ok(fs.existsSync(settingsFile + ".bak"), "settings.json.bak created");
  const installedPlugin = path.join(agyPluginsDir, "agent-harness-freshness");
  assert.ok(fs.existsSync(path.join(installedPlugin, "plugin.json")), "global agy freshness plugin installed");
  const merged = JSON.parse(fs.readFileSync(settingsFile, "utf8"));
  assert.strictEqual(merged.model, "Orchestrator (Neon)");
  assert.deepStrictEqual(merged.trustedWorkspaces, ["/tmp/demo"]);
  assert.strictEqual(merged.statusLine.stack_with_default, true);
  assert.match(merged.statusLine.command, /statusline\.js/);
  assert.strictEqual(agySettings.auditAgySettings(merged).ok, true);

  // Idempotent second run.
  const run2 = captureInstall({
    "--dir": ocDir,
    "--agy-settings": settingsFile,
    "--agy-plugins-dir": agyPluginsDir,
  });
  assert.strictEqual(run2.code, 0, run2.out);
  assert.match(run2.out, /\[current\] settings\.json/);
  assert.match(run2.out, /\[current\] agent-harness-freshness/);

  // Custom user statusLine is wrapped idempotently; --no-agy-statusline keeps it untouched; --force resets it.
  const customSettingsFile = path.join(work, "agy", "custom-settings.json");
  fs.writeFileSync(
    customSettingsFile,
    JSON.stringify({ statusLine: { type: "command", command: "/usr/local/bin/my-bar" } }, null, 2)
  );
  const noSl = captureInstall({ "--dir": ocDir, "--agy-settings": customSettingsFile, "--no-agy-statusline": true });
  assert.strictEqual(noSl.code, 0, noSl.out);
  assert.strictEqual(
    JSON.parse(fs.readFileSync(customSettingsFile, "utf8")).statusLine.command,
    "/usr/local/bin/my-bar"
  );

  const wrapRun1 = captureInstall({ "--dir": ocDir, "--agy-settings": customSettingsFile });
  assert.strictEqual(wrapRun1.code, 0, wrapRun1.out);
  assert.match(wrapRun1.out, /wrapping \/usr\/local\/bin\/my-bar/);
  const wrappedCmd = JSON.parse(fs.readFileSync(customSettingsFile, "utf8")).statusLine.command;
  assert.match(wrappedCmd, /statusline\.js --wrap \/usr\/local\/bin\/my-bar$/);

  const wrapRun2 = captureInstall({ "--dir": ocDir, "--agy-settings": customSettingsFile });
  assert.strictEqual(wrapRun2.code, 0, wrapRun2.out);
  assert.match(wrapRun2.out, /\[current\] settings\.json/);
  assert.strictEqual(
    JSON.parse(fs.readFileSync(customSettingsFile, "utf8")).statusLine.command,
    wrappedCmd
  );

  const forceWrapReset = captureInstall({
    "--dir": ocDir,
    "--agy-settings": customSettingsFile,
    "--force": true,
  });
  assert.strictEqual(forceWrapReset.code, 0, forceWrapReset.out);
  assert.doesNotMatch(
    JSON.parse(fs.readFileSync(customSettingsFile, "utf8")).statusLine.command,
    /--wrap/
  );

  // Explicit --agy-model override resolves alias.
  const run3 = captureInstall({
    "--dir": ocDir,
    "--agy-settings": settingsFile,
    "--agy-model": "fast",
  });
  assert.strictEqual(run3.code, 0, run3.out);
  assert.strictEqual(
    JSON.parse(fs.readFileSync(settingsFile, "utf8")).model,
    "gemini-4-hydrogen-high"
  );

  // --no-agy skips agy settings cleanly.
  const noAgy = captureInstall({
    "--dir": ocDir,
    "--agy-settings": settingsFile,
    "--agy-model": "carbon",
    "--no-agy": true,
  });
  assert.strictEqual(noAgy.code, 0, noAgy.out);
  assert.match(noAgy.out, /--no-agy/);
  assert.strictEqual(
    JSON.parse(fs.readFileSync(settingsFile, "utf8")).model,
    "gemini-4-hydrogen-high"
  );

  // dogfood links .agents/skills.json and .agents/plugins/agent-harness and removes cleanly.
  const dogDir = tmpdir("agy-dogfood-");
  const origLog = console.log;
  console.log = () => {};
  try {
    h.dogfood(dogDir, {});
  } finally {
    console.log = origLog;
  }
  const skillsLink = path.join(dogDir, ".agents", "skills.json");
  const pluginLink = path.join(dogDir, ".agents", "plugins", "agent-harness");
  const workflowsLink = path.join(dogDir, ".agents", "workflows");
  assert.ok(fs.lstatSync(skillsLink).isSymbolicLink(), ".agents/skills.json symlinked");
  assert.ok(fs.lstatSync(pluginLink).isSymbolicLink(), ".agents/plugins/agent-harness symlinked");
  assert.ok(fs.lstatSync(workflowsLink).isSymbolicLink(), ".agents/workflows symlinked");

  console.log = () => {};
  try {
    h.dogfood(dogDir, { "--remove": true });
  } finally {
    console.log = origLog;
  }
  assert.ok(!fs.existsSync(skillsLink), ".agents/skills.json removed");
  assert.ok(!fs.existsSync(pluginLink), ".agents/plugins/agent-harness removed");
  assert.ok(!fs.existsSync(workflowsLink), ".agents/workflows removed");

  // doctor reports agy cleanly both when absent and when present on PATH.
  const docRepo = tmpdir("agy-doctor-");
  initGitFixture(docRepo, "main");
  const cli = path.join(ROOT, "bin", "agent-harness.js");

  const absentRes = spawnSync(process.execPath, [cli, "doctor", "--target", docRepo], {
    encoding: "utf8",
    env: { ...process.env, PATH: path.dirname(process.execPath) + ":/usr/bin:/bin" },
  });
  assert.match(absentRes.stdout, /\[ok  \] agy: not on PATH \(optional/);

  const fakeBin = tmpdir("agy-fakebin-");
  const fakeAgy = path.join(fakeBin, "agy");
  fs.writeFileSync(fakeAgy, "#!/bin/sh\necho 'agy 1.5.19'\n", { mode: 0o755 });
  fs.mkdirSync(path.join(docRepo, ".agents", "plugins", "agent-harness"), { recursive: true });
  fs.mkdirSync(path.join(docRepo, ".agents", "workflows"), { recursive: true });
  fs.writeFileSync(path.join(docRepo, ".agents", "skills.json"), '{"entries":[]}\n');
  fs.writeFileSync(
    path.join(docRepo, ".agents", "plugins", "agent-harness", "hooks.json"),
    "{}\n"
  );
  fs.writeFileSync(path.join(docRepo, ".agents", "workflows", "persona_dispatch.py"), "# stub\n");
  fs.writeFileSync(path.join(docRepo, ".agents", "workflows", "feature_pipeline.py"), "# stub\n");
  const presentRes = spawnSync(process.execPath, [cli, "doctor", "--target", docRepo], {
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${fakeBin}:${path.dirname(process.execPath)}:/usr/bin:/bin`,
      HARNESS_AGY_SETTINGS: settingsFile,
      HARNESS_AGY_PLUGINS_DIR: agyPluginsDir,
    },
  });
  assert.match(presentRes.stdout, /\[ok  \] agy: agy 1\.5\.19/);
  assert.match(presentRes.stdout, /\[ok  \] agy plugin: .*deployed/);
  assert.match(presentRes.stdout, /\[ok  \] agy global freshness: agent-harness-freshness ->/);
  assert.match(presentRes.stdout, /\[ok  \] agy settings: model=gemini-4-hydrogen-high; managed denies present; badge=on/);

  // doctor warns on unwrapped custom statusLine and reports ok once wrapped.
  const unwrappedDoctorSettings = path.join(work, "agy", "unwrapped-doctor.json");
  const baseMergedForDoc = agySettings.mergeAgySettings({}).merged;
  fs.writeFileSync(
    unwrappedDoctorSettings,
    JSON.stringify(
      {
        ...baseMergedForDoc,
        statusLine: { type: "command", command: "/usr/local/bin/my-bar", enabled: true },
      },
      null,
      2
    )
  );
  const docUnwrappedRes = spawnSync(process.execPath, [cli, "doctor", "--target", docRepo], {
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${fakeBin}:${path.dirname(process.execPath)}:/usr/bin:/bin`,
      HARNESS_AGY_SETTINGS: unwrappedDoctorSettings,
      HARNESS_AGY_PLUGINS_DIR: agyPluginsDir,
    },
  });
  assert.match(docUnwrappedRes.stdout, /\[warn\] agy settings: .*custom statusLine without harness badge/);

  captureInstall({ "--dir": ocDir, "--agy-settings": unwrappedDoctorSettings });
  const docWrappedRes = spawnSync(process.execPath, [cli, "doctor", "--target", docRepo], {
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${fakeBin}:${path.dirname(process.execPath)}:/usr/bin:/bin`,
      HARNESS_AGY_SETTINGS: unwrappedDoctorSettings,
      HARNESS_AGY_PLUGINS_DIR: agyPluginsDir,
    },
  });
  assert.match(
    docWrappedRes.stdout,
    /\[ok  \] agy settings: .*badge=on \(wrapping \/usr\/local\/bin\/my-bar\)/
  );

  // agent-harness run --agent agy [--model <alias>]
  const agyInv = h.resolveRunInvocation({ "--agent": "agy", "--model": "fast", "--agy": "/bin/agy" }, {});
  assert.strictEqual(agyInv.agent, "agy");
  assert.deepStrictEqual(agyInv.argsFor("hello"), [
    "-p",
    "hello",
    "--output-format",
    "stream-json",
    "--model",
    "gemini-4-hydrogen-high",
  ]);
  const ocInv = h.resolveRunInvocation({ "--opencode": "/bin/opencode" }, {});
  assert.strictEqual(ocInv.agent, "opencode");
  assert.deepStrictEqual(ocInv.argsFor("hello"), ["run", "hello"]);
  assert.throws(() => h.resolveRunInvocation({ "--agent": "unknown" }, {}), /invalid --agent/i);
});
