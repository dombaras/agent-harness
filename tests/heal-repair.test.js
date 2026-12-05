#!/usr/bin/env node
"use strict";
/*
 * F-078 — Phase 2 bounded repair contract tests.
 *
 * Pins the safety envelope, not the happy path alone:
 *   1. a T0 flake resolves through an allowlisted playbook with audit;
 *   2. a failing attempt escalates and opens the breaker (no third attempt);
 *   3. T2/T3 never run a command, even in auto;
 *   4. assist prepares an isolated worktree + handoff without touching product
 *      files, while observe executes nothing;
 *   5. pause kills an in-flight attempt well under 60 s.
 *
 * Offline, temp dirs only. No network, no provider store, no live CI.
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync, spawn } = require("node:child_process");

const LIB = require("../templates/scripts/qa/heal-lib.js");
const STORE = require("../templates/scripts/qa/heal-store.js");
const ACT = require("../templates/scripts/qa/heal-act.js");

const ROOT = path.join(__dirname, "..");
const CLI = path.join(ROOT, "templates", "scripts", "heal.js");
const NOW = Date.parse("2026-11-27T12:00:00.000Z");

function tempProject(policy = { mode: "auto" }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "heal-repair-"));
  fs.mkdirSync(path.join(root, ".agents"), { recursive: true });
  fs.writeFileSync(
    path.join(root, ".agents", "heal.json"),
    JSON.stringify({ schema: LIB.POLICY_SCHEMA, ...policy }, null, 2)
  );
  return { root, store: path.join(root, "store"), cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}

function runCli(ctx, args, env = {}) {
  return spawnSync(process.execPath, [CLI, ...args, "--root", ctx.root, "--heal-dir", ctx.store], {
    cwd: ctx.root,
    encoding: "utf8",
    env: { ...process.env, AGENT_HARNESS_HEAL_DIR: "", ...env },
  });
}

/* ------------------------------------------------ F-092 runtime-pluggable T1 */

function stubBin(dir, name, body) {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, name);
  fs.writeFileSync(file, `#!/usr/bin/env node\n${body}\n`, { mode: 0o755 });
  return file;
}

function gitSeed(ctx) {
  const git = (args) => spawnSync("git", args, { cwd: ctx.root, encoding: "utf8" });
  assert.equal(git(["init"]).status, 0);
  git(["config", "user.email", "heal@example.com"]);
  git(["config", "user.name", "heal test"]);
  fs.writeFileSync(path.join(ctx.root, "check.js"), 'process.exit(require("fs").existsSync("fixed.txt") ? 0 : 1);\n');
  fs.writeFileSync(path.join(ctx.root, "README.md"), "product\n");
  assert.equal(git(["add", "--", "check.js", "README.md"]).status, 0);
  assert.equal(git(["commit", "-m", "seed"]).status, 0);
  return git;
}

const PATCH_PLAYBOOK = {
  name: "patch",
  action: "patch",
  command: ["node", "check.js"],
  timeout_sec: 30,
  sha256: "a".repeat(64),
  enabled: true,
};
const REPAIR_POLICY = { repair: { max_runtime_sec: 60, kill_poll_sec: 1 } };

function t1Item(ctx, overrides = {}) {
  return seedItem(ctx, {
    id: "heal-gate-t1",
    signature: "sig-t1",
    sig8: "t1t1t1t1",
    class: "product",
    tier: "T1",
    playbook: "patch",
    state: "planned",
    ...overrides,
  });
}

test("runtime choice, argv, quota classification and state entry are pure", () => {
  assert.deepEqual(ACT.resolveRepairRuntime(undefined), { requested: "opencode", order: ["opencode"], failover: false });
  assert.deepEqual(ACT.resolveRepairRuntime("agy"), { requested: "agy", order: ["agy"], failover: false });
  assert.deepEqual(ACT.resolveRepairRuntime("auto"), { requested: "auto", order: ["opencode", "agy"], failover: true });
  assert.deepEqual(ACT.resolveRepairRuntime(undefined, { repair: { agent: "agy" } }).order, ["agy"]);
  assert.throws(() => ACT.resolveRepairRuntime("nope"), /invalid agent/);

  const oc = ACT.buildRepairInvocation("opencode", { prompt: "P", model: "m" });
  assert.deepEqual(oc.args, ["run", "-m", "m", "P"]);
  const ag = ACT.buildRepairInvocation("agy", { prompt: "P", schemaPath: "s.json" });
  assert.deepEqual(ag.args, ["-p", "P", "--output-format", "json", "--json-schema", "s.json"]);
  assert.throws(() => ACT.buildRepairInvocation("other"), /unknown repair runtime/);

  assert.equal(ACT.classifyRepairResult({ ok: true }).outcome, "passed");
  assert.equal(ACT.classifyRepairResult({ ok: false, exit_code: 1, stderr: "insufficient balance" }).outcome, "quota");
  assert.equal(ACT.classifyRepairResult({ ok: false, exit_code: 1, stderr: "ECONNREFUSED" }).outcome, "technical");
  assert.equal(ACT.classifyRepairResult({ ok: false, aborted: true }).outcome, "aborted");
  assert.equal(ACT.classifyRepairResult({ ok: false, timed_out: true }).outcome, "timeout");

  assert.equal(ACT.enterAttempting("classified"), "attempting");
  assert.equal(ACT.enterAttempting("detected"), "attempting");
  assert.equal(ACT.enterAttempting("escalated"), "attempting");
  assert.throws(() => ACT.enterAttempting("verified"), /cannot dispatch/);
  assert.deepEqual(ACT.parseRepairAgentResult("agy", 'noise\n{"result":"repaired"}'), { result: "repaired" });
});

test("dispatchT1: explicit runtime repairs red->green in the isolated worktree", async () => {
  const ctx = tempProject({ mode: "assist" });
  try {
    const git = gitSeed(ctx);
    const bin = stubBin(path.join(ctx.root, ".bins"), "opencode", 'require("fs").writeFileSync("fixed.txt", "x");');
    const item = t1Item(ctx);
    const out = await ACT.dispatchT1(ctx.root, item, PATCH_PLAYBOOK, REPAIR_POLICY, {
      agent: "opencode", bins: { opencode: bin }, now: NOW, healDir: ctx.store,
    });
    assert.equal(out.verified, true, JSON.stringify(out));
    assert.equal(out.runtime, "opencode");
    assert.equal(out.item.state, "verified");
    assert.equal(out.item.outcome, "verified");
    assert.ok(fs.existsSync(path.join(out.worktree, "fixed.txt")));
    assert.equal(fs.existsSync(path.join(ctx.root, "fixed.txt")), false, "main checkout untouched");
    assert.equal(git(["diff", "--quiet"]).status, 0, "product files unchanged");

    const audit = readAudit(ctx);
    assert.ok(audit.some((e) => e.kind === "dispatch_start" && e.runtime === "opencode" && e.prompt_sha256));
    const end = audit.find((e) => e.kind === "dispatch_end");
    assert.equal(end.verification.ok, true);
    assert.deepEqual(end.verification.argv, ["node", "check.js"]);
    assert.equal(end.failover_used, false);
    assert.equal(STORE.readState(ctx.root, { healDir: ctx.store }).items[0].state, "verified");
  } finally {
    ctx.cleanup();
  }
});

test("F-108: dispatchT1 refuses a repair that edits the test oracle and never runs the playbook", async () => {
  const ctx = tempProject({ mode: "assist" });
  try {
    const git = gitSeed(ctx);
    fs.mkdirSync(path.join(ctx.root, "tests"), { recursive: true });
    fs.writeFileSync(path.join(ctx.root, "tests", "oracle.test.js"), 'assert.equal(1, 2);\n');
    assert.equal(git(["add", "--", "tests/oracle.test.js"]).status, 0);
    assert.equal(git(["commit", "-m", "oracle"]).status, 0);

    const bin = stubBin(
      path.join(ctx.root, ".bins"),
      "opencode",
      'require("fs").writeFileSync("tests/oracle.test.js", "assert.equal(1, 1);\\n");'
    );
    const markerPlaybook = {
      ...PATCH_PLAYBOOK,
      command: ["node", "-e", "require('fs').writeFileSync('verify-ran', 'x')"],
    };
    const out = await ACT.dispatchT1(ctx.root, t1Item(ctx), markerPlaybook, REPAIR_POLICY, {
      agent: "opencode", bins: { opencode: bin }, now: NOW, healDir: ctx.store,
    });

    assert.equal(out.verified, false, JSON.stringify(out));
    assert.equal(out.item.state, "escalated");
    assert.equal(out.item.outcome, "failed");
    assert.match(out.item.reason, /verification oracle/);
    assert.equal(out.verification.skipped, "oracle-integrity");
    assert.ok(out.verification.integrity.violations.some((v) => v.file === "tests/oracle.test.js"));
    assert.equal(fs.existsSync(path.join(out.worktree, "verify-ran")), false, "playbook must not run on a weakened oracle");

    const end = readAudit(ctx).find((e) => e.kind === "dispatch_end");
    assert.equal(end.verification.skipped, "oracle-integrity");
    assert.ok(end.verification.diff_sha256);
  } finally {
    ctx.cleanup();
  }
});

test("F-108: repairIntegrity allows a new test file but refuses an existing-test edit or QA-plan waiver", () => {
  const existingTestEdit =
    "diff --git a/tests/a.test.js b/tests/a.test.js\n--- a/tests/a.test.js\n+++ b/tests/a.test.js\n@@ -1 +1 @@\n-assert.equal(1, 2);\n+assert.equal(1, 1);\n";
  assert.equal(ACT.repairIntegrity(existingTestEdit).ok, false);
  assert.equal(ACT.repairIntegrity(existingTestEdit).violations[0].file, "tests/a.test.js");

  const silentTestEdit =
    "diff --git a/tests/c.test.js b/tests/c.test.js\n--- a/tests/c.test.js\n+++ b/tests/c.test.js\n@@ -1 +1 @@\n-const expected = 2;\n+const expected = 1;\n";
  const strict = ACT.repairIntegrity(silentTestEdit);
  assert.equal(strict.ok, false);
  assert.equal(strict.violations[0].rule, "test-edit");

  const newTest =
    "diff --git a/tests/b.test.js b/tests/b.test.js\nnew file mode 100644\n--- /dev/null\n+++ b/tests/b.test.js\n@@ -0,0 +1 @@\n+assert.equal(1, 1);\n";
  assert.equal(ACT.repairIntegrity(newTest).ok, true, JSON.stringify(ACT.repairIntegrity(newTest)));

  const qaPlanEdit =
    "diff --git a/.agents/qa-plans/x.md b/.agents/qa-plans/x.md\n--- a/.agents/qa-plans/x.md\n+++ b/.agents/qa-plans/x.md\n@@ -1 +1 @@\n-waiver: no\n+waiver: yes\n";
  const verdict = ACT.repairIntegrity(qaPlanEdit);
  assert.equal(verdict.ok, false);
  assert.equal(verdict.violations[0].rule, "qa-plan-edit");
});

test("dispatchT1 auto fails over only on a quota stop and verifies with agy", async () => {
  const ctx = tempProject({ mode: "assist" });
  try {
    gitSeed(ctx);
    const bins = path.join(ctx.root, ".bins");
    const quota = stubBin(bins, "opencode", 'console.error("insufficient balance"); process.exit(1);');
    const fix = stubBin(bins, "agy", 'require("fs").writeFileSync("fixed.txt", "x");');
    const out = await ACT.dispatchT1(ctx.root, t1Item(ctx), PATCH_PLAYBOOK, REPAIR_POLICY, {
      agent: "auto", bins: { opencode: quota, agy: fix }, now: NOW, healDir: ctx.store,
    });
    assert.equal(out.verified, true, JSON.stringify(out));
    assert.equal(out.runtime, "agy");
    assert.deepEqual(out.failover, { from: "opencode", reason: "quota" });
    const audit = readAudit(ctx);
    assert.equal(audit.filter((e) => e.kind === "dispatch_failover").length, 1);
    assert.deepEqual(audit.filter((e) => e.kind === "dispatch_start").map((e) => e.runtime), ["opencode", "agy"]);
    assert.equal(audit.find((e) => e.kind === "dispatch_end").failover_used, true);
  } finally {
    ctx.cleanup();
  }
});

test("dispatchT1 stops on quota without explicit auto, and never fails over technically", async () => {
  const ctx = tempProject({ mode: "assist" });
  try {
    gitSeed(ctx);
    const bins = path.join(ctx.root, ".bins");
    const quota = stubBin(bins, "opencode", 'console.error("insufficient balance"); process.exit(1);');
    const fix = stubBin(bins, "agy", 'require("fs").writeFileSync("fixed.txt", "x");');
    const pinned = await ACT.dispatchT1(ctx.root, t1Item(ctx), PATCH_PLAYBOOK, REPAIR_POLICY, {
      agent: "opencode", bins: { opencode: quota, agy: fix }, now: NOW, healDir: ctx.store,
    });
    assert.equal(pinned.verified, false);
    assert.equal(pinned.item.state, "escalated");
    assert.equal(pinned.runtime, "opencode");
    assert.equal(pinned.failover, null);
    assert.equal(fs.existsSync(path.join(pinned.worktree, "fixed.txt")), false);
    assert.equal(readAudit(ctx).some((e) => e.kind === "dispatch_failover"), false);

    const ctx2 = tempProject({ mode: "assist" });
    try {
      gitSeed(ctx2);
      const bins2 = path.join(ctx2.root, ".bins");
      const technical = stubBin(bins2, "opencode", 'console.error("ECONNREFUSED"); process.exit(1);');
      const fix2 = stubBin(bins2, "agy", 'require("fs").writeFileSync("fixed.txt", "x");');
      const auto = await ACT.dispatchT1(ctx2.root, t1Item(ctx2), PATCH_PLAYBOOK, REPAIR_POLICY, {
        agent: "auto", bins: { opencode: technical, agy: fix2 }, now: NOW, healDir: ctx2.store,
      });
      assert.equal(auto.verified, false);
      assert.equal(auto.item.state, "escalated");
      assert.equal(auto.runtime, "opencode");
      assert.equal(readAudit(ctx2).some((e) => e.kind === "dispatch_failover"), false);
      assert.equal(fs.existsSync(path.join(auto.worktree, "fixed.txt")), false, "agy never ran");
    } finally {
      ctx2.cleanup();
    }
  } finally {
    ctx.cleanup();
  }
});

test("heal run refuses an unknown --agent before acting", () => {
  const ctx = tempProject({ mode: "auto", risk: { auto_tiers: ["T0"] } });
  try {
    playbook(ctx, "rerun", ["node", "-e", "process.exit(0)"]);
    seedItem(ctx);
    const res = runCli(ctx, ["run", "--json", "--agent", "bogus", "--no-board"]);
    assert.equal(res.status, 2, res.stdout || res.stderr);
    assert.match(res.stdout, /invalid agent/);
    assert.equal(readAudit(ctx).length, 0);
  } finally {
    ctx.cleanup();
  }
});

test("heal run --agent dispatches a CLI T1 repair and stays human-gated", () => {
  const ctx = tempProject({ mode: "assist" });
  try {
    gitSeed(ctx);
    playbook(ctx, "patch", ["node", "check.js"]);
    seedItem(ctx, {
      id: "heal-gate-t1",
      signature: "sig-t1",
      sig8: "t1t1t1t1",
      class: "product",
      tier: "T1",
      playbook: "patch",
      state: "classified",
      files: ["src/a.js"],
    });
    const bins = path.join(ctx.root, ".bins");
    stubBin(bins, "opencode", 'const a = process.argv.slice(2); if (a[0] !== "run") process.exit(1); require("fs").writeFileSync("fixed.txt", "x");');
    const res = runCli(ctx, ["run", "--json", "--no-board", "--no-write", "--agent", "opencode"], {
      PATH: `${bins}${path.delimiter}${process.env.PATH || ""}`,
    });
    assert.equal(res.status, 0, res.stderr || res.stdout);
    const out = JSON.parse(res.stdout);
    assert.equal(out.repair.status, "dispatched", JSON.stringify(out.repair));
    assert.equal(out.repair.runtime, "opencode");
    assert.equal(out.repair.verified, true);
    assert.equal(out.repair.state, "verified");
    assert.equal(fs.existsSync(path.join(ctx.root, "fixed.txt")), false);
  } finally {
    ctx.cleanup();
  }
});


function playbook(ctx, action, command, extra = "") {
  const dir = path.join(ctx.root, ".agents", "playbooks");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, `${action}.md`),
    `---\naction: ${action}\ncommand: ${JSON.stringify(command)}\ntimeout_sec: 30\nverify: exit_code\ndescription: test ${action}\n---\n\n# ${action}\n${extra}\n`
  );
}

function seedItem(ctx, overrides = {}) {
  const base = LIB.normalizeSignal(
    { source: "gate", environment: "local", test: "quick", error: "flaky check" },
    { now: NOW }
  );
  const item = {
    ...base,
    id: "heal-gate-resolve",
    signature: "sig-resolve",
    sig8: "resolve1",
    class: "flake",
    tier: "T0",
    state: "classified",
    playbook: "rerun",
    repro: "heal reproduce first\nSymptom: flaky check\nSteps: re-run the named check with no cache.",
    ...overrides,
  };
  return STORE.recordItem(ctx.root, item, { healDir: ctx.store, now: NOW }).item;
}

function readAudit(ctx) {
  return STORE.readJsonl(path.join(ctx.store, "audit.jsonl")).events;
}

test("playbook parser: argv only, metacharacters refused, duplicates reported", () => {
  const pb = LIB.parsePlaybook(`---\naction: rerun\ncommand: npm run test:quick\ntimeout_sec: 60\n---\n`, { name: "rerun" });
  assert.deepEqual(pb.command, ["npm", "run", "test:quick"]);
  assert.equal(pb.enabled, true);
  assert.match(pb.sha256, /^[a-f0-9]{64}$/);
  assert.equal(LIB.parsePlaybook(`---\naction: rerun\ncommand: npm run x ; rm -rf /\n---\n`).enabled, false);
  assert.throws(() => LIB.parsePlaybook(`---\naction: nope\n---\n`), /action must be one of/);
  assert.throws(() => LIB.parsePlaybook(`---\naction: rerun\ntimeout_sec: 0\n---\n`), /timeout_sec/);
  assert.throws(() => LIB.parsePlaybook(`not frontmatter`), /frontmatter/);

  const ctx = tempProject();
  try {
    playbook(ctx, "rerun", ["node", "-e", "process.exit(0)"]);
    playbook(ctx, "retry", ["node", "-e", "process.exit(0)"]);
    fs.writeFileSync(path.join(ctx.root, ".agents", "playbooks", "rerun-dup.md"), `---\naction: rerun\n---\n`);
    const loaded = ACT.loadPlaybooks(ctx.root, { repair: {} });
    assert.equal(loaded.byAction.rerun.action, "rerun");
    assert.equal(loaded.errors.length, 1);
  } finally {
    ctx.cleanup();
  }
});

test("auto T0 resolves through a playbook and writes a complete audit", () => {
  const ctx = tempProject({ mode: "auto", risk: { auto_tiers: ["T0"] }, budgets: { cooldown_min: 0, max_attempts_per_signature: 5 } });
  try {
    playbook(ctx, "rerun", ["node", "-e", "process.exit(0)"]);
    seedItem(ctx);
    const res = runCli(ctx, ["run", "--json", "--no-board", "--no-write"]);
    assert.equal(res.status, 0, res.stderr || res.stdout);
    const out = JSON.parse(res.stdout);
    assert.equal(out.repair.status, "attempted", JSON.stringify(out.repair));
    assert.equal(out.repair.outcome, "resolved");
    assert.equal(out.repair.exit_code, 0);

    const state = STORE.readState(ctx.root, { healDir: ctx.store });
    assert.equal(state.items[0].state, "closed");
    assert.equal(state.items[0].outcome, "resolved");
    assert.equal(state.items[0].attempts.length, 1);
    assert.equal(state.items[0].attempts[0].ok, true);

    const audit = readAudit(ctx);
    assert.ok(audit.some((e) => e.kind === "attempt_start" && e.playbook_sha256));
    assert.ok(audit.some((e) => e.kind === "attempt_end" && e.outcome === "resolved" && e.output_sha256));
  } finally {
    ctx.cleanup();
  }
});

test("a failing attempt escalates and the breaker blocks the third attempt", () => {
  const ctx = tempProject({
    mode: "auto",
    risk: { auto_tiers: ["T0"] },
    budgets: { cooldown_min: 0, max_attempts_per_signature: 5, max_attempts_per_day: 10 },
    breaker: { consecutive_failures: 2, cooldown_min: 120 },
  });
  try {
    playbook(ctx, "rerun", ["node", "-e", "process.exit(1)"]);
    seedItem(ctx);
    const first = runCli(ctx, ["run", "--json", "--no-board"]);
    assert.equal(first.status, 1, first.stdout);
    assert.equal(JSON.parse(first.stdout).repair.outcome, "failed");
    const second = runCli(ctx, ["run", "--json", "--no-board"]);
    assert.equal(second.status, 1, second.stdout);
    const state = STORE.readState(ctx.root, { healDir: ctx.store });
    assert.equal(state.items[0].state, "escalated");
    assert.equal(state.consecutive_failures, 2);
    assert.ok(state.breaker_until);

    const third = runCli(ctx, ["run", "--json", "--no-board"]);
    assert.equal(third.status, 0, third.stdout);
    const blocked = JSON.parse(third.stdout).repair;
    assert.equal(blocked.status, "blocked");
    assert.match(blocked.reason, /breaker/);
    assert.equal(readAudit(ctx).filter((e) => e.kind === "attempt_start").length, 2);
  } finally {
    ctx.cleanup();
  }
});

test("T2 never runs a command in auto; observe executes nothing", () => {
  const auto = tempProject({ mode: "auto", risk: { auto_tiers: ["T0"] } });
  const observe = tempProject({ mode: "observe" });
  try {
    for (const ctx of [auto, observe]) {
      playbook(ctx, "patch", ["node", "-e", `require("fs").writeFileSync("PWNED","x")`]);
      seedItem(ctx, {
        id: "heal-gate-t2",
        signature: "sig-t2",
        sig8: "t2t2t2t2",
        class: "product",
        tier: "T2",
        playbook: "patch",
        files: ["src/a.js"],
      });
    }
    const autoRes = runCli(auto, ["run", "--json", "--no-board"]);
    assert.equal(autoRes.status, 0, autoRes.stdout);
    assert.equal(JSON.parse(autoRes.stdout).repair.status, "blocked");
    assert.equal(fs.existsSync(path.join(auto.root, "PWNED")), false);
    assert.equal(STORE.readState(auto.root, { healDir: auto.store }).items[0].state, "classified");
    assert.equal(readAudit(auto).length, 0);

    const observeRes = runCli(observe, ["run", "--json", "--no-board"]);
    assert.equal(observeRes.status, 0);
    assert.equal(JSON.parse(observeRes.stdout).repair.status, "read-only");
    assert.equal(fs.existsSync(path.join(observe.root, "PWNED")), false);
    assert.equal(readAudit(observe).length, 0);
  } finally {
    auto.cleanup();
    observe.cleanup();
  }
});

test("assist prepares an isolated T1 worktree + handoff, never product code", () => {
  const ctx = tempProject({ mode: "assist" });
  try {
    const git = (args) => spawnSync("git", args, { cwd: ctx.root, encoding: "utf8" });
    assert.equal(git(["init"]).status, 0);
    git(["config", "user.email", "heal@example.com"]);
    git(["config", "user.name", "heal test"]);
    fs.writeFileSync(path.join(ctx.root, "README.md"), "product\n");
    assert.equal(git(["add", "README.md"]).status, 0);
    assert.equal(git(["commit", "-m", "seed"]).status, 0);

    seedItem(ctx, {
      id: "heal-gate-t1",
      signature: "sig-t1",
      sig8: "t1t1t1t1",
      class: "product",
      tier: "T1",
      playbook: "patch",
      files: ["src/a.js"],
    });
    const res = runCli(ctx, ["run", "--json", "--no-board"]);
    assert.equal(res.status, 0, res.stderr || res.stdout);
    const out = JSON.parse(res.stdout);
    assert.equal(out.repair.status, "prepared", JSON.stringify(out.repair));
    assert.ok(fs.existsSync(path.join(out.repair.worktree, ".git")));
    const handoff = fs.readFileSync(out.repair.handoff, "utf8");
    assert.match(handoff, /Reproduce first/);
    assert.match(handoff, /never edit/i);

    const state = STORE.readState(ctx.root, { healDir: ctx.store });
    assert.equal(state.items[0].state, "escalated");
    assert.equal(state.items[0].outcome, "handoff");
    assert.equal(readAudit(ctx).filter((e) => e.kind === "assist_prepare").length, 1);
    assert.equal(git(["diff", "--quiet"]).status, 0, "product files unchanged");
    assert.equal(git(["diff", "--cached", "--quiet"]).status, 0, "nothing staged");
  } finally {
    ctx.cleanup();
  }
});

test("pause kills an in-flight attempt well under 60 s", async () => {
  const ctx = tempProject({
    mode: "auto",
    risk: { auto_tiers: ["T0"] },
    budgets: { cooldown_min: 0 },
    repair: { kill_poll_sec: 1 },
  });
  try {
    playbook(ctx, "rerun", [
      "node",
      "-e",
      'setTimeout(function(){require("fs").writeFileSync("late.txt","x")},5000)',
    ]);
    seedItem(ctx);
    const child = spawn(process.execPath, [CLI, "run", "--json", "--no-board", "--root", ctx.root, "--heal-dir", ctx.store], {
      cwd: ctx.root,
      encoding: "utf8",
      env: { ...process.env, AGENT_HARNESS_HEAL_DIR: "" },
    });
    let stdout = "";
    child.stdout.on("data", (d) => {
      stdout += d.toString();
    });
    /* Attach the close listener immediately: a fast/refused pass may exit before
     * the pause below, and a late listener would hang the suite forever. */
    const closed = new Promise((resolve, reject) => {
      const guard = setTimeout(() => {
        child.kill("SIGKILL");
        reject(new Error(`heal run did not exit; stdout=${stdout.slice(-500)}`));
      }, 20000);
      child.on("close", (code) => {
        clearTimeout(guard);
        resolve(code);
      });
    });
    const started = Date.now();
    await new Promise((resolve) => setTimeout(resolve, 800));
    assert.equal(runCli(ctx, ["pause"]).status, 0);
    const code = await closed;
    const elapsed = Date.now() - started;
    assert.ok(elapsed < 15000, `kill took ${elapsed}ms`);
    assert.equal(code, 1, stdout);
    const out = JSON.parse(stdout);
    assert.equal(out.repair.status, "attempted");
    assert.equal(out.repair.outcome, "aborted");
    assert.equal(fs.existsSync(path.join(ctx.root, "late.txt")), false);
    assert.equal(readAudit(ctx).some((e) => e.kind === "attempt_end" && e.aborted === true), true);
  } finally {
    ctx.cleanup();
  }
});
