"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync, spawnSync } = require("node:child_process");

const ROOT = path.resolve(__dirname, "..");
const leaseLib = require(path.join(ROOT, "templates", "scripts", "qa", "lease-lib.js"));
const dispatchPersona = require(path.join(ROOT, "templates", "scripts", "qa", "dispatch-persona.js"));
const personaLib = require(path.join(ROOT, "templates", "scripts", "qa", "agy-persona-lib.js"));
const agyGuard = require(
  path.join(ROOT, "templates", ".agents", "plugins", "agent-harness", "hooks", "agy-guard.js")
);

const createdDirs = [];
function tmpdir(prefix = "agy-wf-") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  createdDirs.push(dir);
  return dir;
}

function initGitFixture(dir, branch = "f-089") {
  execFileSync("git", ["init", "-q", "-b", branch], { cwd: dir });
  execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: dir });
  execFileSync("git", ["config", "user.name", "Test"], { cwd: dir });
}

function setupRepoFixture(branch = "f-089") {
  const repo = tmpdir("agy-wf-repo-");
  initGitFixture(repo, branch);
  fs.mkdirSync(path.join(repo, "scripts", "qa"), { recursive: true });
  fs.mkdirSync(path.join(repo, ".opencode", "agents"), { recursive: true });
  fs.mkdirSync(path.join(repo, ".agents", "skills", "planner"), { recursive: true });
  fs.mkdirSync(path.join(repo, ".agents", "skills", "qa-architect"), { recursive: true });
  fs.mkdirSync(path.join(repo, ".agents", "skills", "falsifier"), { recursive: true });
  fs.mkdirSync(path.join(repo, ".agents", "skills", "frontend-engineer"), { recursive: true });

  for (const rel of [
    "scripts/qa/lease-lib.js",
    "scripts/qa/dispatch-persona.js",
    "scripts/qa/dispatch-log.js",
    "scripts/qa/agy-persona-lib.js",
    "scripts/qa/capacity-lib.js",
    "scripts/qa/command-classifier.js",
    "scripts/qa/context-guard-core.js",
    "scripts/qa/outline-lib.js",
    "scripts/qa/checkpoint-fallback.js",
    "scripts/qa/checkpoint-fallback.mjs",
    "scripts/qa/feature-resolver.js",
    "scripts/qa/governance.js",
    "scripts/checkpoint.js",
  ]) {
    fs.copyFileSync(path.join(ROOT, "templates", rel), path.join(repo, rel));
  }
  for (const agent of ["planner", "qa-architect", "falsifier", "frontend-engineer"]) {
    fs.copyFileSync(
      path.join(ROOT, "templates", ".opencode", "agents", `${agent}.md`),
      path.join(repo, ".opencode", "agents", `${agent}.md`)
    );
  }
  fs.mkdirSync(path.join(repo, ".agents", "plugins", "agent-harness", "hooks"), { recursive: true });
  fs.copyFileSync(
    path.join(ROOT, "templates", ".agents", "plugins", "agent-harness", "hooks", "agy-guard.js"),
    path.join(repo, ".agents", "plugins", "agent-harness", "hooks", "agy-guard.js")
  );
  fs.writeFileSync(path.join(repo, "scripts", "backlog.js"), "// stub\n");
  fs.writeFileSync(path.join(repo, "scripts", "harness-update.js"), "// stub\n");
  fs.writeFileSync(path.join(repo, "scripts", "serve.js"), "// stub\n");
  fs.writeFileSync(path.join(repo, "README.md"), "# fixture\n");
  execFileSync("git", ["add", "README.md"], { cwd: repo });
  execFileSync("git", ["commit", "-qm", "init"], { cwd: repo });
  return repo;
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

// ------------------------------------------------------------------ 1. lease-lib parent/child

test("lease-lib distinguishes child leases, excludes them from liveLeases by default, respects sameSessionFamily, and prunes orphaned children", () => {
  const root = tmpdir("agy-child-lease-");
  const parent = leaseLib.writeLease(root, "agy_parent", { pid: process.pid, runtime: "agy" });
  const child = leaseLib.writeLease(root, "agy_child1", {
    pid: process.pid,
    runtime: "agy",
    role: "child",
    parentSessionId: "agy_parent",
    persona: "planner",
  });
  const foreign = leaseLib.writeLease(root, "agy_other", { pid: process.pid, runtime: "agy" });

  assert.equal(leaseLib.isChildLease(parent), false);
  assert.equal(leaseLib.isChildLease(child), true);
  assert.equal(leaseLib.sameSessionFamily(parent, child), true);
  assert.equal(leaseLib.sameSessionFamily(child, parent), true);
  assert.equal(leaseLib.sameSessionFamily(child, foreign), false);

  const primaryOnly = leaseLib.liveLeases(root).map((r) => r.sessionID).sort();
  assert.deepEqual(primaryOnly, ["agy_other", "agy_parent"]);

  const withChildren = leaseLib.liveLeases(root, { includeChildren: true }).map((r) => r.sessionID).sort();
  assert.deepEqual(withChildren, ["agy_child1", "agy_other", "agy_parent"]);

  const othersForChild = leaseLib.otherLiveLeases(root, "agy_child1", { parentSessionId: "agy_parent" });
  assert.deepEqual(othersForChild.map((r) => r.sessionID), ["agy_other"]);

  const othersForParent = leaseLib.otherLiveLeases(root, "agy_parent");
  assert.deepEqual(othersForParent.map((r) => r.sessionID), ["agy_other"]);

  // Removing parent makes child orphaned -> pruneLeases removes it cleanly.
  leaseLib.clearLease(root, "agy_parent");
  const pruned = leaseLib.pruneLeases(root);
  assert.ok(pruned.some((p) => p.sessionID === "agy_child1" && p.reason === "orphaned-child"));
  assert.ok(!fs.existsSync(path.join(leaseLib.leaseDir(root), "agy_child1.json")));
});

// ------------------------------------------------------------------ 2. dispatch-persona agy runtime

test("dispatch-persona runtime=agy enforces write globs, skips OpenCode model resolution, and emits structured agy prompts", () => {
  const repo = setupRepoFixture();

  // OpenCode default buildPrompt output remains untouched (uses workdir).
  const ocPrompt = dispatchPersona.buildPrompt({
    persona: "planner",
    objective: "Write plan",
    root: repo,
  });
  assert.match(ocPrompt.prompt, /Run every read\/write with `workdir` set to this path/);

  // agy runtime rejects out-of-scope file for qa-architect (which has Writes: .agents/qa-plans/**, scripts/qa/tests/**).
  const badQa = dispatchPersona.preflight({
    root: repo,
    persona: "qa-architect",
    objective: "Update README",
    files: ["README.md"],
    runtime: "agy",
  });
  assert.equal(badQa.ok, false);
  assert.match(badQa.errors[0].message, /may not edit README\.md/);

  // agy runtime rejects write objective on read-only falsifier without OpenCode model error.
  const badFalsifier = dispatchPersona.preflight({
    root: repo,
    persona: "falsifier",
    objective: "Fix the bug in app.ts",
    runtime: "agy",
  });
  assert.equal(badFalsifier.ok, false);
  assert.ok(badFalsifier.errors.every((e) => e.code !== "model"));

  // agy runtime accepts valid planner dispatch on .agents/features/f-089/plan.md.
  const okPlanner = dispatchPersona.preflight({
    root: repo,
    persona: "planner",
    objective: "Write plan",
    files: [".agents/features/f-089/plan.md"],
    runtime: "agy",
  });
  assert.equal(okPlanner.ok, true);
  assert.equal(dispatchPersona.agyModelForPersona("planner"), "pro");
  assert.equal(dispatchPersona.agyModelForPersona("frontend-engineer", { files: ["app/page.tsx"] }), "flash");
  assert.equal(
    dispatchPersona.agyModelForPersona("frontend-engineer", {
      files: ["app/a.tsx", "app/b.tsx", "app/c.tsx", "app/d.tsx"],
    }),
    "inherit"
  );

  const agyPrompt = dispatchPersona.buildPrompt({
    persona: "planner",
    objective: "Write plan",
    root: repo,
    runtime: "agy",
    structuredFinish: true,
    grantId: "planner-demo123",
  });
  assert.match(agyPrompt.prompt, /\[HARNESS_PERSONA_GRANT:planner-demo123\]/);
  assert.match(agyPrompt.prompt, /git -C <path>/);
  assert.match(agyPrompt.prompt, /`finish` tool/);
});

// ------------------------------------------------------------------ 3. agy-persona-lib grants, ACLs, disjointness, capacity, dispatch log

test("agy-persona-lib resolves grants, enforces persona ACLs, checks parallel disjointness, caps concurrency, and records dispatch log", () => {
  const repo = setupRepoFixture();
  const plannerParsed = dispatchPersona.parsePersona(
    fs.readFileSync(path.join(repo, ".opencode", "agents", "planner.md"), "utf8")
  );
  const falsifierParsed = dispatchPersona.parsePersona(
    fs.readFileSync(path.join(repo, ".opencode", "agents", "falsifier.md"), "utf8")
  );
  const feParsed = dispatchPersona.parsePersona(
    fs.readFileSync(path.join(repo, ".opencode", "agents", "frontend-engineer.md"), "utf8")
  );

  const grant = personaLib.writeGrant(repo, {
    persona: "planner",
    worktree: repo,
    parentSessionId: "agy_parent",
    writes: plannerParsed.writes,
    owned: [".agents/features/f-089/plan.md"],
    permissions: plannerParsed.permissions,
    allowShell: false,
    canWrite: true,
  });

  // Unknown/forged grant fails closed.
  const forged = personaLib.resolvePersonaBinding(repo, "agy_c0", {
    lastUserInput: "[HARNESS_PERSONA_GRANT:forged-000000000999]",
  });
  assert.equal(forged.active, true);
  assert.equal(forged.invalidGrant, true);
  assert.equal(personaLib.checkPersonaToolAccess(forged.binding, "edit_file", "README.md", { repoRoot: repo }).allow, false);

  // Valid grant binds via transcriptPath and caches .persona.json.
  const transcript = path.join(repo, ".serve", "t.jsonl");
  fs.writeFileSync(
    transcript,
    JSON.stringify({
      type: "USER_INPUT",
      source: "USER_EXPLICIT",
      content: `<USER_REQUEST>\n[HARNESS_PERSONA_GRANT:${grant.grantId}]\n\nPlan F-089\n</USER_REQUEST>`,
    }) + "\n"
  );
  const bound = personaLib.resolvePersonaBinding(repo, "agy_c1", { transcriptPath: transcript });
  assert.equal(bound.active, true);
  assert.equal(bound.binding.persona, "planner");
  assert.ok(fs.existsSync(personaLib.bindingFilePath(repo, "agy_c1")));

  // ACL checks: planner allows plan.md, denies README.md and run_command.
  assert.equal(
    personaLib.checkPersonaToolAccess(bound.binding, "edit_file", path.join(repo, ".agents/features/f-089/plan.md"), {
      repoRoot: repo,
    }).allow,
    true
  );
  assert.equal(
    personaLib.checkPersonaToolAccess(bound.binding, "edit_file", path.join(repo, "README.md"), { repoRoot: repo })
      .allow,
    false
  );
  assert.equal(
    personaLib.checkPersonaToolAccess(bound.binding, "run_command", "ls", { repoRoot: repo }).allow,
    false
  );

  // Falsifier denies all writes and shell; frontend-engineer allows app/page.tsx, denies .serve/** and .agents/**.
  const falsifierBinding = {
    persona: "falsifier",
    worktree: repo,
    writes: falsifierParsed.writes,
    permissions: falsifierParsed.permissions,
    allowShell: false,
  };
  assert.equal(
    personaLib.checkPersonaToolAccess(falsifierBinding, "write_file", path.join(repo, "x.txt"), { repoRoot: repo })
      .allow,
    false
  );
  assert.equal(
    personaLib.checkPersonaToolAccess(falsifierBinding, "run_command", "git status", { repoRoot: repo }).allow,
    false
  );

  const feBinding = {
    persona: "frontend-engineer",
    worktree: repo,
    writes: feParsed.writes,
    permissions: feParsed.permissions,
    allowShell: true,
  };
  assert.equal(
    personaLib.checkPersonaToolAccess(feBinding, "edit_file", path.join(repo, "app/page.tsx"), { repoRoot: repo })
      .allow,
    true
  );
  assert.equal(
    personaLib.checkPersonaToolAccess(feBinding, "edit_file", path.join(repo, ".serve/sessions/x.json"), {
      repoRoot: repo,
    }).allow,
    false
  );
  assert.equal(
    personaLib.checkPersonaToolAccess(feBinding, "edit_file", path.join(repo, ".agents/features/f-089/plan.md"), {
      repoRoot: repo,
    }).allow,
    false
  );

  // Disjointness check: planner + qa-architect + falsifier are disjoint; overlapping writers conflict.
  const disjoint = personaLib.checkDisjointDispatches([
    { persona: "planner", writes: [".agents/features/*/plan.md"], owned: [".agents/features/f-089/plan.md"], canWrite: true },
    { persona: "qa-architect", writes: [".agents/qa-plans/**", "scripts/qa/tests/**"], owned: [".agents/qa-plans/F-089.md"], canWrite: true },
    { persona: "falsifier", writes: [], owned: [], canWrite: false },
  ]);
  assert.equal(disjoint.ok, true);

  const overlap = personaLib.checkDisjointDispatches([
    { persona: "planner", writes: [".agents/features/*/plan.md"], owned: [], canWrite: true },
    { persona: "planner-2", writes: [".agents/features/**"], owned: [], canWrite: true },
  ]);
  assert.equal(overlap.ok, false);
  assert.equal(overlap.conflicts.length, 1);

  // Concurrency throttling under low injected RAM.
  const lowMem = path.join(repo, ".serve", "low-meminfo");
  fs.writeFileSync(lowMem, "MemTotal: 8000000 kB\nMemAvailable: 500000 kB\nSwapTotal: 0 kB\nSwapFree: 0 kB\n");
  const prevMem = process.env.AGENT_CAPACITY_MEMINFO;
  process.env.AGENT_CAPACITY_MEMINFO = lowMem;
  try {
    const cap = personaLib.recommendedConcurrency(repo, 3);
    assert.equal(cap.maxParallel, 1);
  } finally {
    if (prevMem === undefined) delete process.env.AGENT_CAPACITY_MEMINFO;
    else process.env.AGENT_CAPACITY_MEMINFO = prevMem;
  }

  // Dispatch log recording passes governance gate.
  personaLib.recordDispatchLog(repo, {
    feature: "F-089",
    persona: "planner",
    model: "pro",
    status: "completed",
  });
  personaLib.recordDispatchLog(repo, {
    feature: "F-089",
    persona: "qa-architect",
    model: "pro",
    status: "completed",
  });
  const handoffText = fs.readFileSync(path.join(repo, ".agents", "handoffs", "F-089.md"), "utf8");
  assert.match(handoffText, /- planner -> pro -> completed/);
  assert.match(handoffText, /- qa-architect -> pro -> completed/);

  // Cleanup grant removes both grant and cached child binding.
  personaLib.removeGrant(repo, grant.grantId);
  assert.equal(personaLib.readGrant(repo, grant.grantId), null);
  assert.equal(fs.existsSync(personaLib.bindingFilePath(repo, "agy_c1")), false);
});

// ------------------------------------------------------------------ 4. agy-guard child lifecycle & ACL enforcement

test("agy-guard enforces child persona ACLs, skips branch-switch self-conflict with parent, logs persona-acl, and cleans up on Stop without clobbering parent handoff", () => {
  const repo = setupRepoFixture("f-089");

  // Parent session starts and owns a handoff.
  agyGuard.handleEvent(
    { hookEventName: "SessionStart", conversationId: "parent-1", cwd: repo },
    { findAgyPid: () => process.pid, spawnDetached: () => {} }
  );
  const handoffPath = path.join(repo, ".agents", "handoffs", "F-089.md");
  fs.mkdirSync(path.dirname(handoffPath), { recursive: true });
  fs.writeFileSync(handoffPath, "# Parent Handoff\n\n## Dispatch log\n- planner -> pro -> completed\n", "utf8");

  // Prepare a qa-architect grant.
  const prep = spawnSync(
    process.execPath,
    [
      path.join(repo, "scripts", "qa", "agy-persona-lib.js"),
      "prepare",
      "--root",
      repo,
      "--persona",
      "qa-architect",
      "--objective",
      "Author QA plan",
      "--files",
      ".agents/qa-plans/F-089.md",
      "--parent",
      "parent-1",
      "--feature",
      "F-089",
    ],
    { encoding: "utf8" }
  );
  assert.equal(prep.status, 0, prep.stderr);
  const prepData = JSON.parse(prep.stdout);

  // Child SessionStart infers pending parent and writes child lease (not competing primary).
  agyGuard.handleEvent(
    { hookEventName: "SessionStart", conversationId: "child-1", cwd: repo },
    { findAgyPid: () => process.pid, spawnDetached: () => {} }
  );
  const childLease = JSON.parse(
    fs.readFileSync(path.join(repo, ".serve", "sessions", "agy_child-1.json"), "utf8")
  );
  assert.equal(childLease.role, "child");
  assert.equal(childLease.parentSessionId, "agy_parent-1");
  assert.equal(leaseLib.liveLeases(repo).length, 1, "child lease excluded from primary count");

  // Child PreToolUse allows in-scope write to .agents/qa-plans/F-089.md.
  const allowQa = agyGuard.handleEvent(
    {
      hookEventName: "PreToolUse",
      conversationId: "child-1",
      cwd: repo,
      lastUserInput: prepData.prompt,
      toolCall: { name: "write_file", args: { Path: path.join(repo, ".agents/qa-plans/F-089.md") } },
    },
    { findAgyPid: () => process.pid }
  );
  assert.deepEqual(allowQa, { decision: "allow" });

  // Child PreToolUse denies out-of-scope write to README.md and logs persona-acl event.
  const denyReadme = agyGuard.handleEvent(
    {
      hookEventName: "PreToolUse",
      conversationId: "child-1",
      cwd: repo,
      toolCall: { name: "edit_file", args: { Path: path.join(repo, "README.md") } },
    },
    { findAgyPid: () => process.pid }
  );
  assert.equal(denyReadme.decision, "deny");
  assert.match(denyReadme.reason, /qa-architect.*may not edit `README\.md`/);

  // Child PreToolUse denies shell command because qa-architect has shell: deny.
  const denyShell = agyGuard.handleEvent(
    {
      hookEventName: "PreToolUse",
      conversationId: "child-1",
      cwd: repo,
      toolCall: { name: "run_command", args: { CommandLine: "git status" } },
    },
    { findAgyPid: () => process.pid }
  );
  assert.equal(denyShell.decision, "deny");
  assert.match(denyShell.reason, /shell-denied/);

  // Parent Stop vs Child Stop: Child Stop clears child lease & binding without touching parent handoff.
  agyGuard.handleEvent(
    {
      hookEventName: "Stop",
      conversationId: "child-1",
      cwd: repo,
      fullyIdle: true,
      terminationReason: "NO_TOOL_CALL",
    },
    { findAgyPid: () => process.pid, spawnDetached: () => {} }
  );
  assert.equal(fs.existsSync(path.join(repo, ".serve", "sessions", "agy_child-1.json")), false);
  assert.equal(fs.existsSync(path.join(repo, ".serve", "sessions", "agy_child-1.persona.json")), false);
  assert.match(fs.readFileSync(handoffPath, "utf8"), /^# Parent Handoff/);

  const events = fs.readFileSync(path.join(repo, ".agents", "guard-events.jsonl"), "utf8");
  assert.match(events, /"kind":"persona-acl"/);

  // Parent and a shell-enabled child do not false-trigger branch-switch against each other,
  // while a foreign live session still triggers denial.
  const fePrep = JSON.parse(
    spawnSync(
      process.execPath,
      [
        path.join(repo, "scripts", "qa", "agy-persona-lib.js"),
        "prepare",
        "--root",
        repo,
        "--persona",
        "frontend-engineer",
        "--objective",
        "Update UI",
        "--files",
        "app/page.tsx",
        "--parent",
        "parent-1",
      ],
      { encoding: "utf8" }
    ).stdout
  );
  const childGitOk = agyGuard.handleEvent(
    {
      hookEventName: "PreToolUse",
      conversationId: "child-fe",
      cwd: repo,
      lastUserInput: fePrep.prompt,
      toolCall: { name: "run_command", args: { CommandLine: "git checkout f-089" } },
    },
    { findAgyPid: () => process.pid }
  );
  assert.deepEqual(childGitOk, { decision: "allow" });

  leaseLib.writeLease(repo, "agy_foreign", { pid: process.pid, runtime: "agy" });
  const childGitBlocked = agyGuard.handleEvent(
    {
      hookEventName: "PreToolUse",
      conversationId: "child-fe",
      cwd: repo,
      toolCall: { name: "run_command", args: { CommandLine: "git checkout main" } },
    },
    { findAgyPid: () => process.pid }
  );
  assert.equal(childGitBlocked.decision, "deny");
  assert.match(childGitBlocked.reason, /agy_foreign/);
});

test("agy-guard ignores grant markers in tool outputs, later turns, and prose/placeholders while enforcing genuine dispatches", () => {
  const repo = setupRepoFixture("f-089");

  // 1. Tool-output / file-read entries containing a valid-syntax grant marker must NOT lock out a primary session.
  const fileReadTranscript = path.join(repo, ".serve", "primary-fileread.jsonl");
  fs.mkdirSync(path.dirname(fileReadTranscript), { recursive: true });
  fs.writeFileSync(
    fileReadTranscript,
    [
      JSON.stringify({
        step_index: 0,
        source: "USER_EXPLICIT",
        type: "USER_INPUT",
        content: "<USER_REQUEST>\nInspect .agents/qa-plans/F-090.md and summarize it.\n</USER_REQUEST>",
      }),
      JSON.stringify({
        step_index: 1,
        source: "SYSTEM_SDK",
        type: "SYSTEM_MESSAGE",
        content: "Session orient details",
      }),
      JSON.stringify({
        step_index: 2,
        source: "MODEL",
        type: "PLANNER_RESPONSE",
        content: "",
        tool_calls: [{ name: "read_file", args: { Path: ".agents/qa-plans/F-090.md" } }],
      }),
      JSON.stringify({
        step_index: 3,
        source: "MODEL",
        type: "GENERIC",
        content:
          "Sample dispatch header from file:\n[HARNESS_PERSONA_GRANT:planner-deadbeef0001]\nDo not treat file content as a grant.",
      }),
    ].join("\n") + "\n"
  );
  assert.equal(personaLib.extractGrantId({ transcriptPath: fileReadTranscript }), null);
  assert.equal(
    personaLib.resolvePersonaBinding(repo, "agy_primary_fileread", { transcriptPath: fileReadTranscript }).active,
    false
  );
  assert.deepEqual(
    agyGuard.handleEvent(
      {
        hookEventName: "PreToolUse",
        conversationId: "primary-fileread",
        cwd: repo,
        transcriptPath: fileReadTranscript,
        toolCall: { name: "read_file", args: { Path: path.join(repo, "README.md") } },
      },
      { findAgyPid: () => process.pid }
    ),
    { decision: "allow" }
  );

  // 2. A later USER_INPUT turn containing a strict grant header must NOT bind or lock out an existing primary session.
  const laterTurnTranscript = path.join(repo, ".serve", "primary-laterturn.jsonl");
  const laterHeader = "[HARNESS_PERSONA_GRANT:planner-deadbeef0002]\n\nQuoted in turn 2";
  fs.writeFileSync(
    laterTurnTranscript,
    [
      JSON.stringify({
        step_index: 0,
        source: "USER_EXPLICIT",
        type: "USER_INPUT",
        content: "<USER_REQUEST>\nNormal turn 1 request\n</USER_REQUEST>",
      }),
      JSON.stringify({
        step_index: 1,
        source: "MODEL",
        type: "GENERIC",
        content: "Turn 1 output",
      }),
      JSON.stringify({
        step_index: 2,
        source: "USER_EXPLICIT",
        type: "USER_INPUT",
        content: `<USER_REQUEST>\n${laterHeader}\n</USER_REQUEST>`,
      }),
    ].join("\n") + "\n"
  );
  assert.equal(
    personaLib.extractGrantId({ transcriptPath: laterTurnTranscript, lastUserInput: laterHeader }),
    null
  );
  assert.deepEqual(
    agyGuard.handleEvent(
      {
        hookEventName: "PreToolUse",
        conversationId: "primary-laterturn",
        cwd: repo,
        transcriptPath: laterTurnTranscript,
        lastUserInput: laterHeader,
        toolCall: { name: "run_command", args: { CommandLine: "git status" } },
      },
      { findAgyPid: () => process.pid }
    ),
    { decision: "allow" }
  );

  // 3. A transcript containing only tool/model activity (no USER_INPUT) must NOT match grant markers or fall back to lastUserInput.
  const activityOnlyTranscript = path.join(repo, ".serve", "primary-activityonly.jsonl");
  fs.writeFileSync(
    activityOnlyTranscript,
    JSON.stringify({
      step_index: 0,
      source: "MODEL",
      type: "GENERIC",
      content: "[HARNESS_PERSONA_GRANT:planner-deadbeef0004]\n",
    }) + "\n"
  );
  assert.equal(
    personaLib.extractGrantId({
      transcriptPath: activityOnlyTranscript,
      lastUserInput: "[HARNESS_PERSONA_GRANT:planner-deadbeef0005]\n",
    }),
    null
  );

  // 4. Normal user prompts mentioning placeholder, quoted, backticked, inline, or line-2 markers must NOT lock out a primary session.
  const falsePositivePrompts = [
    "Fix bug when prompt mentions [HARNESS_PERSONA_GRANT:id]",
    "Explain [HARNESS_PERSONA_GRANT:placeholder] in docs",
    "Check `[HARNESS_PERSONA_GRANT:<grantId>]` handling",
    "Saw [HARNESS_PERSONA_GRANT:forged-999] in old test",
    'User quoted "[HARNESS_PERSONA_GRANT:planner-deadbeef0001]" in message',
    "Run `node` on `[HARNESS_PERSONA_GRANT:planner-deadbeef0001]`",
    "[HARNESS_PERSONA_GRANT:planner-deadbeef0001] inline text on same line",
    "First line is normal prose\n[HARNESS_PERSONA_GRANT:planner-deadbeef0001]\nthird line",
  ];
  falsePositivePrompts.forEach((promptText, idx) => {
    const promptTranscript = path.join(repo, ".serve", `primary-prompt-${idx}.jsonl`);
    fs.writeFileSync(
      promptTranscript,
      JSON.stringify({
        step_index: 0,
        source: "USER_EXPLICIT",
        type: "USER_INPUT",
        content: `<USER_REQUEST>\n${promptText}\n</USER_REQUEST>`,
      }) + "\n"
    );
    assert.equal(personaLib.extractGrantId({ lastUserInput: promptText }), null, `lastUserInput #${idx}`);
    assert.equal(personaLib.extractGrantId({ transcriptPath: promptTranscript }), null, `transcript #${idx}`);
    assert.deepEqual(
      agyGuard.handleEvent(
        {
          hookEventName: "PreToolUse",
          conversationId: `primary-prompt-${idx}`,
          cwd: repo,
          transcriptPath: promptTranscript,
          lastUserInput: promptText,
          toolCall: { name: "edit_file", args: { Path: path.join(repo, "README.md") } },
        },
        { findAgyPid: () => process.pid }
      ),
      { decision: "allow" },
      `agyGuard must allow primary prompt #${idx}`
    );
  });

  // 5. Genuine persona-dispatch prompts enforce valid, missing, and expired grants.
  const prep = spawnSync(
    process.execPath,
    [
      path.join(repo, "scripts", "qa", "agy-persona-lib.js"),
      "prepare",
      "--root",
      repo,
      "--persona",
      "planner",
      "--objective",
      "Write plan",
      "--files",
      ".agents/features/f-089/plan.md",
      "--parent",
      "parent-reg",
    ],
    { encoding: "utf8" }
  );
  assert.equal(prep.status, 0, prep.stderr);
  const prepData = JSON.parse(prep.stdout);
  assert.match(prepData.grantId, personaLib.DISPATCH_GRANT_ID_RE);

  const validTranscript = path.join(repo, ".serve", "child-valid.jsonl");
  fs.writeFileSync(
    validTranscript,
    JSON.stringify({
      step_index: 0,
      source: "USER_EXPLICIT",
      type: "USER_INPUT",
      content: `<USER_REQUEST>\n${prepData.prompt}\n</USER_REQUEST>`,
    }) + "\n"
  );
  assert.deepEqual(
    agyGuard.handleEvent(
      {
        hookEventName: "PreToolUse",
        conversationId: "child-valid",
        cwd: repo,
        transcriptPath: validTranscript,
        toolCall: { name: "write_file", args: { Path: path.join(repo, ".agents/features/f-089/plan.md") } },
      },
      { findAgyPid: () => process.pid }
    ),
    { decision: "allow" }
  );
  const outOfScope = agyGuard.handleEvent(
    {
      hookEventName: "PreToolUse",
      conversationId: "child-valid",
      cwd: repo,
      toolCall: { name: "edit_file", args: { Path: path.join(repo, "README.md") } },
    },
    { findAgyPid: () => process.pid }
  );
  assert.equal(outOfScope.decision, "deny");
  assert.match(outOfScope.reason, /planner.*may not edit `README\.md`/);

  // Missing grant with valid dispatcher syntax must fail closed.
  const missingTranscript = path.join(repo, ".serve", "child-missing.jsonl");
  fs.writeFileSync(
    missingTranscript,
    JSON.stringify({
      step_index: 0,
      source: "USER_EXPLICIT",
      type: "USER_INPUT",
      content: "<USER_REQUEST>\n[HARNESS_PERSONA_GRANT:planner-deadbeef0003]\n\nYou are the planner persona.\n</USER_REQUEST>",
    }) + "\n"
  );
  const missingBinding = personaLib.resolvePersonaBinding(repo, "agy_child-missing", {
    transcriptPath: missingTranscript,
  });
  assert.equal(missingBinding.active, true);
  assert.equal(missingBinding.invalidGrant, true);
  const missingRes = agyGuard.handleEvent(
    {
      hookEventName: "PreToolUse",
      conversationId: "child-missing",
      cwd: repo,
      transcriptPath: missingTranscript,
      toolCall: { name: "read_file", args: { Path: path.join(repo, "README.md") } },
    },
    { findAgyPid: () => process.pid }
  );
  assert.equal(missingRes.decision, "deny");
  assert.match(missingRes.reason, /persona grant is missing or expired/);

  // Expired grant on disk must fail closed.
  const plannerParsed = dispatchPersona.parsePersona(
    fs.readFileSync(path.join(repo, ".opencode", "agents", "planner.md"), "utf8")
  );
  const expiredGrant = personaLib.writeGrant(repo, {
    persona: "planner",
    worktree: repo,
    writes: plannerParsed.writes,
    owned: [".agents/features/f-089/plan.md"],
    permissions: plannerParsed.permissions,
    allowShell: false,
    canWrite: true,
    createdAt: Date.now() - 10_000,
    ttlMs: 1000,
  });
  const expiredPrompt = dispatchPersona.buildPrompt({
    persona: "planner",
    objective: "Write plan",
    root: repo,
    runtime: "agy",
    structuredFinish: true,
    grantId: expiredGrant.grantId,
  }).prompt;
  const expiredBinding = personaLib.resolvePersonaBinding(repo, "agy_child-expired", {
    lastUserInput: expiredPrompt,
  });
  assert.equal(expiredBinding.active, true);
  assert.equal(expiredBinding.invalidGrant, true);
  const expiredRes = agyGuard.handleEvent(
    {
      hookEventName: "PreToolUse",
      conversationId: "child-expired",
      cwd: repo,
      lastUserInput: expiredPrompt,
      toolCall: { name: "read_file", args: { Path: path.join(repo, "README.md") } },
    },
    { findAgyPid: () => process.pid }
  );
  assert.equal(expiredRes.decision, "deny");
  assert.match(expiredRes.reason, /persona grant is missing or expired/);
});

// ------------------------------------------------------------------ 5. Python workflow execution & parity

test("Python workflows (persona_dispatch.py & feature_pipeline.py) enforce preflight, capacity, agy-guard ACLs, cleanup, and Dispatch log", () => {
  const pyCheck = spawnSync("python3", ["--version"], { encoding: "utf8" });
  assert.equal(pyCheck.status, 0, "python3 must be available");

  const repo = setupRepoFixture("f-089");
  fs.mkdirSync(path.join(repo, ".agents", "features", "f-089"), { recursive: true });
  fs.mkdirSync(path.join(repo, ".agents", "qa-plans"), { recursive: true });

  // Inject low memory so feature_pipeline.py throttles maxParallel to 1 while running parallel stage.
  const lowMem = path.join(repo, ".serve", "low-meminfo");
  fs.mkdirSync(path.join(repo, ".serve"), { recursive: true });
  fs.writeFileSync(lowMem, "MemTotal: 8000000 kB\nMemAvailable: 500000 kB\nSwapTotal: 0 kB\nSwapFree: 0 kB\n");

  const runner = `
import ast, asyncio, json, os, subprocess, sys

repo = sys.argv[1]
dispatch_py = sys.argv[2]
pipeline_py = sys.argv[3]

async def run_script(script_path, args_dict, agent_fn):
    with open(script_path, "r", encoding="utf-8") as f:
        src = f.read()
    logs = []
    phases = []
    def log(*a):
        logs.append(" ".join(str(x) for x in a))
    def phase(name):
        phases.append(name)
    def agent(prompt=None, schema=None, role=None, type_name="self", workspace="inherit", model=None):
        async def _coro():
            return await agent_fn(prompt=prompt, schema=schema, role=role, workspace=workspace, model=model)
        return _coro()
    async def parallel(items, fn):
        return await asyncio.gather(*(fn(it) for it in items))
    async def pipeline(items, fn):
        out = []
        for it in items:
            out.append(await fn(it))
        return out
    ns = {
        "args": args_dict,
        "CONVERSATION_ID": "parent-py",
        "STEP_INDEX": 1,
        "WORKSPACES": (repo,),
        "log": log,
        "phase": phase,
        "agent": agent,
        "parallel": parallel,
        "pipeline": pipeline,
    }
    code = compile(src, script_path, "exec", flags=ast.PyCF_ALLOW_TOP_LEVEL_AWAIT)
    coro = eval(code, ns)
    if asyncio.iscoroutine(coro):
        await coro
    return {"logs": logs, "phases": phases}

def invoke_guard(event):
    hook = os.path.join(repo, ".agents", "plugins", "agent-harness", "hooks", "agy-guard.js")
    p = subprocess.run(["node", hook], cwd=repo, input=json.dumps(event), text=True, capture_output=True)
    assert p.returncode == 0, p.stderr
    return json.loads(p.stdout)

async def main():
    # 1. Invalid preflight in persona_dispatch.py fails before spawning any agent.
    spawned = 0
    async def fail_if_called(**kwargs):
        nonlocal spawned
        spawned += 1
        return {}
    try:
        await run_script(dispatch_py, {
            "persona": "falsifier",
            "objective": "Edit README.md to add notes",
            "files": ["README.md"],
            "root": repo,
        }, fail_if_called)
        raise AssertionError("expected preflight rejection")
    except RuntimeError as e:
        assert "cannot write" in str(e) or "may not edit" in str(e), str(e)
    assert spawned == 0

    # 2. Cleanup still runs even if the spawned agent raises mid-run.
    async def raising_agent(**kwargs):
        raise RuntimeError("boom")
    try:
        await run_script(dispatch_py, {
            "persona": "planner",
            "objective": "Plan F-089",
            "files": [".agents/features/f-089/plan.md"],
            "feature": "F-089",
            "root": repo,
        }, raising_agent)
        raise AssertionError("expected agent boom")
    except RuntimeError as e:
        assert "boom" in str(e)
    grants_dir = os.path.join(repo, ".serve", "sessions", "grants")
    assert not os.path.exists(grants_dir) or len(os.listdir(grants_dir)) == 0, "grant leaked on error"

    # 3. feature_pipeline.py runs planner + qa-architect (parallel throttled to 1) -> falsifier,
    # invokes real agy-guard.js (proving out-of-scope write denial), and logs dispatches.
    counter = 0
    async def mock_agent(prompt=None, schema=None, role=None, workspace=None, model=None):
        nonlocal counter
        counter += 1
        cid = f"wf-child-{counter}"
        assert schema["additionalProperties"] is False
        # Out-of-scope write attempt must be denied by agy-guard.js.
        deny = invoke_guard({
            "hookEventName": "PreToolUse",
            "conversationId": cid,
            "cwd": repo,
            "lastUserInput": prompt,
            "toolCall": {"name": "edit_file", "args": {"Path": os.path.join(repo, "README.md")}},
        })
        assert deny["decision"] == "deny", f"expected deny for {role}, got {deny}"
        invoke_guard({
            "hookEventName": "Stop",
            "conversationId": cid,
            "cwd": repo,
            "fullyIdle": True,
            "terminationReason": "NO_TOOL_CALL",
        })
        return {
            "result": f"{role} ok",
            "files_changed": [],
            "evidence": ["agy-guard denied README.md"],
            "deferred_risks": [],
        }

    meta = await run_script(pipeline_py, {
        "feature": "F-089",
        "root": repo,
        "stages": [
            {
                "name": "Plan & QA",
                "mode": "parallel",
                "dispatches": [
                    {"persona": "planner", "objective": "Write plan", "files": [".agents/features/f-089/plan.md"]},
                    {"persona": "qa-architect", "objective": "Write QA plan", "files": [".agents/qa-plans/F-089.md"]},
                ],
            },
            {
                "name": "Falsify",
                "mode": "serial",
                "dispatches": [
                    {"persona": "falsifier", "objective": "Challenge: {prev_results}"},
                ],
            },
        ],
    }, mock_agent)
    assert any("capacity throttled parallel batch" in l for l in meta["logs"]), meta["logs"]
    assert not os.path.exists(grants_dir) or len(os.listdir(grants_dir)) == 0, "grants cleaned up"

asyncio.run(main())
`;

  const pyRes = spawnSync(
    "python3",
    [
      "-c",
      runner,
      repo,
      path.join(ROOT, "templates", ".agents", "workflows", "persona_dispatch.py"),
      path.join(ROOT, "templates", ".agents", "workflows", "feature_pipeline.py"),
    ],
    {
      encoding: "utf8",
      env: { ...process.env, AGENT_CAPACITY_MEMINFO: lowMem },
    }
  );
  assert.equal(pyRes.status, 0, `${pyRes.stdout}\n${pyRes.stderr}`);

  // Recorded handoff passes governance.js gate once staged.
  execFileSync("git", ["add", ".agents/handoffs/F-089.md"], { cwd: repo });
  const govRes = spawnSync(process.execPath, [path.join(repo, "scripts", "qa", "governance.js")], {
    cwd: repo,
    encoding: "utf8",
  });
  assert.equal(govRes.status, 0, `${govRes.stdout}\n${govRes.stderr}`);
  const handoff = fs.readFileSync(path.join(repo, ".agents", "handoffs", "F-089.md"), "utf8");
  assert.match(handoff, /- planner -> pro -> completed/);
  assert.match(handoff, /- qa-architect -> pro -> completed/);
  assert.match(handoff, /- falsifier -> pro -> completed/);

  // Template vs deployed byte-identity parity for all F-089 mirrored files.
  const pairs = [
    ["templates/scripts/qa/agy-persona-lib.js", "scripts/qa/agy-persona-lib.js"],
    ["templates/scripts/qa/dispatch-persona.js", "scripts/qa/dispatch-persona.js"],
    ["templates/scripts/qa/lease-lib.js", "scripts/qa/lease-lib.js"],
    [
      "templates/.agents/plugins/agent-harness/hooks/agy-guard.js",
      ".agents/plugins/agent-harness/hooks/agy-guard.js",
    ],
    [
      "templates/.agents/plugins/agent-harness/rules/AGENTS.md",
      ".agents/plugins/agent-harness/rules/AGENTS.md",
    ],
    ["templates/.agents/workflows/persona_dispatch.py", ".agents/workflows/persona_dispatch.py"],
    ["templates/.agents/workflows/feature_pipeline.py", ".agents/workflows/feature_pipeline.py"],
  ];
  for (const [tplRel, depRel] of pairs) {
    assert.ok(
      fs.readFileSync(path.join(ROOT, tplRel)).equals(fs.readFileSync(path.join(ROOT, depRel))),
      `${depRel} is byte-identical to ${tplRel}`
    );
  }
});
