"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync, spawnSync } = require("child_process");

const ROOT = path.resolve(__dirname, "..");
const leaseLib = require(path.join(ROOT, "templates", "scripts", "qa", "lease-lib.js"));
const agyGuard = require(
  path.join(ROOT, "templates", ".agents", "plugins", "agent-harness", "hooks", "agy-guard.js")
);
const agyFreshness = require(
  path.join(ROOT, "contrib", "agy-global", "agent-harness-freshness", "hooks", "freshness.js")
);
const agyStatusline = require(path.join(ROOT, "contrib", "agy-global", "statusline.js"));

const createdDirs = [];
function tmpdir(prefix = "agy-par-") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  createdDirs.push(dir);
  return dir;
}

function initGitFixture(dir, branch = "main") {
  execFileSync("git", ["init", "-q", "-b", branch], { cwd: dir });
  execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: dir });
  execFileSync("git", ["config", "user.name", "Test"], { cwd: dir });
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

// ------------------------------------------------------------------ 1. global agy freshness plugin

test("global agy freshness plugin auto-updates stale main, fast-forwards clean worktree, blocks diverged branch, and throttles PreInvocation", () => {
  const fakeHome = tmpdir("agy-fresh-home-");
  fs.writeFileSync(
    path.join(fakeHome, "package.json"),
    JSON.stringify({ name: "opencode-agent-harness", version: "0.7.1" })
  );
  const env = {
    ...process.env,
    AGENT_HARNESS_NO_UPDATE_CHECK: "1",
    XDG_STATE_HOME: path.join(fakeHome, "state"),
  };

  // 1. Stale main checkout triggers sanctioned update and writes restart-needed + notice.
  const mainRepo = tmpdir("agy-fresh-main-");
  initGitFixture(mainRepo, "main");
  fs.writeFileSync(path.join(mainRepo, ".harness.json"), JSON.stringify({ version: "0.6.5" }) + "\n");
  execFileSync("git", ["add", ".harness.json"], { cwd: mainRepo });
  execFileSync("git", ["commit", "-qm", "v0.6.5"], { cwd: mainRepo });

  const updatedTrees = [];
  fs.mkdirSync(path.join(mainRepo, ".serve"), { recursive: true });
  fs.writeFileSync(
    path.join(mainRepo, ".serve", "harness-freshness-notice.json"),
    JSON.stringify({ text: "stale notice" }) + "\n"
  );
  const mainRes = agyFreshness.evaluateTree(mainRepo, {
    harnessHome: fakeHome,
    env,
    findAgyPid: () => process.pid,
    runUpdate: (tree, latest) => {
      updatedTrees.push({ tree, latest });
      fs.writeFileSync(path.join(tree, ".harness.json"), JSON.stringify({ version: latest }) + "\n");
      execFileSync("git", ["add", ".harness.json"], { cwd: tree });
      execFileSync("git", ["commit", "-qm", `chore(harness): 0.6.5 -> ${latest}`], { cwd: tree });
      return { status: 0, stdout: "updated", stderr: "" };
    },
  });
  assert.strictEqual(mainRes.action, "updated-main");
  assert.strictEqual(updatedTrees.length, 1);
  assert.match(mainRes.output.injectSteps[0].systemMessage.systemMessage, /v0\.6\.5 -> v0\.7\.1/);
  assert.strictEqual(
    mainRes.output.injectSteps[0].systemMessage.metadata,
    undefined,
    "systemMessage must not emit metadata.user_markdown (agy 1.5.19 proto scrub panic)"
  );
  const verdict = JSON.parse(
    fs.readFileSync(path.join(mainRepo, ".serve", "harness-freshness.json"), "utf8")
  );
  assert.strictEqual(verdict.status, "restart-needed");
  assert.strictEqual(verdict.active, "0.6.5");
  assert.strictEqual(verdict.have, "0.7.1");
  assert.ok(
    !fs.existsSync(path.join(mainRepo, ".serve", "harness-freshness-notice.json")),
    "successful auto-update clears the stale notice"
  );

  // A current verdict clears a notice left by an earlier turn.
  fs.writeFileSync(
    path.join(mainRepo, ".serve", "harness-freshness-notice.json"),
    JSON.stringify({ text: "stale notice" }) + "\n"
  );
  const currentRes = agyFreshness.evaluateTree(mainRepo, {
    harnessHome: fakeHome,
    env,
    findAgyPid: () => process.pid,
  });
  assert.strictEqual(currentRes.action, "current");
  assert.ok(
    !fs.existsSync(path.join(mainRepo, ".serve", "harness-freshness-notice.json")),
    "current verdict clears the stale notice"
  );

  // 2. PreInvocation is throttled within the recheck window.
  const throttled = agyFreshness.evaluateTree(mainRepo, {
    harnessHome: fakeHome,
    env,
    eventName: "PreInvocation",
    now: Date.now() + 1000,
    findAgyPid: () => process.pid,
  });
  assert.strictEqual(throttled.action, "throttled");

  // 3. Clean stale linked worktree fast-forwards automatically when main is current.
  const wtClean = path.join(tmpdir("agy-fresh-wt-"), "f-1");
  execFileSync("git", ["worktree", "add", "-q", "-b", "f-1", wtClean, "HEAD~1"], { cwd: mainRepo });
  const ffRes = agyFreshness.evaluateTree(wtClean, {
    harnessHome: fakeHome,
    env,
    findAgyPid: () => process.pid,
  });
  assert.strictEqual(ffRes.action, "refreshed-worktree");
  assert.strictEqual(
    JSON.parse(fs.readFileSync(path.join(wtClean, ".harness.json"), "utf8")).version,
    "0.7.1"
  );

  // 4. Diverged linked worktree fails closed with blocked verdict + notice.
  const wtDiv = path.join(tmpdir("agy-fresh-div-"), "f-2");
  execFileSync("git", ["worktree", "add", "-q", "-b", "f-2", wtDiv, "HEAD~1"], { cwd: mainRepo });
  fs.writeFileSync(path.join(wtDiv, "feat.txt"), "work\n");
  execFileSync("git", ["add", "feat.txt"], { cwd: wtDiv });
  execFileSync("git", ["commit", "-qm", "feature commit"], { cwd: wtDiv });
  const divRes = agyFreshness.evaluateTree(wtDiv, {
    harnessHome: fakeHome,
    env,
    findAgyPid: () => process.pid,
  });
  assert.strictEqual(divRes.action, "blocked");
  assert.strictEqual(divRes.reason, "branch has its own commits");
  assert.match(divRes.output.injectSteps[0].systemMessage.systemMessage, /HARNESS FRESHNESS/);
  assert.strictEqual(divRes.output.injectSteps[0].systemMessage.metadata, undefined);
  assert.strictEqual(ffRes.output.injectSteps[0].systemMessage.metadata, undefined);
});

test("global agy freshness plugin runs npm probe and main update detached, strips metadata, and delivers pending notice once", () => {
  const fakeHome = tmpdir("agy-bg-home-");
  fs.writeFileSync(
    path.join(fakeHome, "package.json"),
    JSON.stringify({ name: "opencode-agent-harness", version: "0.7.5" })
  );
  const xdgCache = path.join(fakeHome, "cache");
  const env = {
    ...process.env,
    XDG_CACHE_HOME: xdgCache,
    XDG_STATE_HOME: path.join(fakeHome, "state"),
  };
  delete env.AGENT_HARNESS_NO_UPDATE_CHECK;

  const mainRepo = tmpdir("agy-bg-main-");
  initGitFixture(mainRepo, "main");
  fs.writeFileSync(path.join(mainRepo, ".harness.json"), JSON.stringify({ version: "0.7.4" }) + "\n");
  execFileSync("git", ["add", ".harness.json"], { cwd: mainRepo });
  execFileSync("git", ["commit", "-qm", "v0.7.4"], { cwd: mainRepo });

  // 1. On cache miss and stale main, evaluateTree does NOT invoke npm or update synchronously.
  const spawned = [];
  const t0 = Date.now();
  const res1 = agyFreshness.evaluateTree(mainRepo, {
    harnessHome: fakeHome,
    env: { ...env, AGENT_HARNESS_NPM: "/nonexistent-npm-must-not-run" },
    eventName: "SessionStart",
    findAgyPid: () => process.pid,
    spawnDetached: (cmd, args) => spawned.push({ cmd, args }),
  });
  const elapsed = Date.now() - t0;
  assert.ok(elapsed < 500, `SessionStart cache-miss + stale main must be fast, took ${elapsed}ms`);
  assert.strictEqual(res1.action, "updating-main");
  assert.strictEqual(res1.detached, true);
  assert.ok(
    spawned.some((s) => s.args.includes("--bg-npm-probe")),
    "cache miss spawns detached --bg-npm-probe"
  );
  assert.ok(
    spawned.some((s) => s.args.includes("--bg-update-main")),
    "stale main spawns detached --bg-update-main"
  );
  const updatingVerdict = JSON.parse(
    fs.readFileSync(path.join(mainRepo, ".serve", "harness-freshness.json"), "utf8")
  );
  assert.strictEqual(updatingVerdict.status, "updating");

  // 2. Fresh npm-latest.json cache is read synchronously with zero spawns.
  const cacheFile = path.join(xdgCache, "opencode-agent-harness", "npm-latest.json");
  fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
  fs.writeFileSync(cacheFile, JSON.stringify({ checkedAt: new Date().toISOString(), version: "0.7.5" }));
  const cacheOnlySpawns = [];
  const cachedProbe = agyFreshness.readCachedNpmLatest(env);
  assert.strictEqual(cachedProbe.version, "0.7.5");
  assert.strictEqual(cachedProbe.fresh, true);
  // While status is "updating" within cooldown, another hook call is non-blocking and avoids duplicate update spawn.
  const resWhileUpdating = agyFreshness.evaluateTree(mainRepo, {
    harnessHome: fakeHome,
    env,
    eventName: "SessionStart",
    findAgyPid: () => process.pid,
    spawnDetached: (cmd, args) => cacheOnlySpawns.push({ cmd, args }),
  });
  assert.strictEqual(resWhileUpdating.action, "updating-main");
  assert.strictEqual(resWhileUpdating.alreadyRunning, true);
  assert.strictEqual(cacheOnlySpawns.length, 0);

  // 3. Background main update completion persists a pending notice delivered ONCE on the next throttled PreInvocation.
  const bgSuccess = agyFreshness.applyMainUpdateSync(mainRepo, {
    harnessHome: fakeHome,
    env,
    agyPid: process.pid,
    persistNotice: true,
    runUpdate: (tree, latest) => {
      fs.writeFileSync(path.join(tree, ".harness.json"), JSON.stringify({ version: latest }) + "\n");
      return { status: 0, stdout: "updated", stderr: "" };
    },
  });
  assert.strictEqual(bgSuccess.action, "updated-main");
  assert.strictEqual(bgSuccess.output.injectSteps[0].systemMessage.metadata, undefined);

  const delivered = agyFreshness.evaluateTree(mainRepo, {
    harnessHome: fakeHome,
    env,
    eventName: "PreInvocation",
    now: Date.now() + 1000,
    findAgyPid: () => process.pid,
  });
  assert.strictEqual(delivered.action, "notice");
  assert.strictEqual(delivered.status, "restart-needed");
  assert.match(delivered.output.injectSteps[0].systemMessage.systemMessage, /HARNESS UPDATED/);
  assert.strictEqual(delivered.output.injectSteps[0].systemMessage.metadata, undefined);

  const afterDelivery = agyFreshness.evaluateTree(mainRepo, {
    harnessHome: fakeHome,
    env,
    eventName: "PreInvocation",
    now: Date.now() + 2000,
    findAgyPid: () => process.pid,
  });
  assert.strictEqual(afterDelivery.action, "throttled", "notice is delivered once and does not repeat");

  // 4. Background update failure persists a blocked notice delivered ONCE on the next PreInvocation.
  fs.writeFileSync(path.join(mainRepo, ".harness.json"), JSON.stringify({ version: "0.7.4" }) + "\n");
  const bgFail = agyFreshness.applyMainUpdateSync(mainRepo, {
    harnessHome: fakeHome,
    env,
    agyPid: process.pid,
    persistNotice: true,
    runUpdate: () => ({ status: 1, stdout: "", stderr: "hand-edited file conflict" }),
  });
  assert.strictEqual(bgFail.action, "blocked");
  assert.strictEqual(bgFail.output.injectSteps[0].systemMessage.metadata, undefined);

  const deliveredFail = agyFreshness.evaluateTree(mainRepo, {
    harnessHome: fakeHome,
    env,
    eventName: "PreInvocation",
    now: Date.now() + 3000,
    findAgyPid: () => process.pid,
  });
  assert.strictEqual(deliveredFail.action, "notice");
  assert.strictEqual(deliveredFail.status, "blocked");
  assert.match(deliveredFail.output.injectSteps[0].systemMessage.systemMessage, /hand-edited file conflict/);
  assert.strictEqual(deliveredFail.output.injectSteps[0].systemMessage.metadata, undefined);

  // 5. Blocked worktree paths emit zero metadata.user_markdown.
  const wtStaleMain = path.join(tmpdir("agy-bg-wt-"), "f-stale");
  execFileSync("git", ["worktree", "add", "-q", "-b", "f-stale", wtStaleMain], { cwd: mainRepo });
  const staleMainRes = agyFreshness.evaluateTree(wtStaleMain, {
    harnessHome: fakeHome,
    env: { ...env, AGENT_HARNESS_NO_UPDATE_CHECK: "1" },
    findAgyPid: () => process.pid,
  });
  assert.strictEqual(staleMainRes.action, "blocked");
  assert.strictEqual(staleMainRes.output.injectSteps[0].systemMessage.metadata, undefined);
});

// ------------------------------------------------------------------ 2. agy statusLine harness version badge

test("agy statusline badge formats version, update arrow, restart, and blocked states and stays silent outside harness repos", () => {
  const nonHarness = tmpdir("agy-non-harness-");
  assert.strictEqual(agyStatusline.renderStatusLine({ cwd: nonHarness }, { noColor: true }), "");

  const repo = tmpdir("agy-badge-");
  fs.writeFileSync(path.join(repo, ".harness.json"), JSON.stringify({ version: "0.7.0" }) + "\n");
  assert.strictEqual(
    agyStatusline.renderStatusLine({ workspace: { project_dir: repo } }, { noColor: true }),
    "harness v0.7.0"
  );

  // Update available arrow.
  fs.mkdirSync(path.join(repo, ".serve"), { recursive: true });
  fs.writeFileSync(
    path.join(repo, ".serve", "harness-update.json"),
    JSON.stringify({ deployed: "0.7.0", latest: "0.7.1" })
  );
  assert.strictEqual(
    agyStatusline.renderStatusLine({ cwd: repo }, { noColor: true }),
    "harness v0.7.0 ↑0.7.1"
  );

  // Restart-needed with live PID shows active -> deployed + ↻restart.
  fs.writeFileSync(path.join(repo, ".harness.json"), JSON.stringify({ version: "0.7.1" }) + "\n");
  fs.writeFileSync(
    path.join(repo, ".serve", "harness-freshness.json"),
    JSON.stringify({
      status: "restart-needed",
      have: "0.7.1",
      active: "0.7.0",
      latest: "0.7.1",
      pid: process.pid,
      wrote: Date.now() + 5000,
    })
  );
  assert.strictEqual(
    agyStatusline.renderStatusLine({ cwd: repo }, { noColor: true }),
    "harness v0.7.0 → v0.7.1 ↻restart"
  );

  // Blocked state shows ⚠update failed.
  fs.writeFileSync(
    path.join(repo, ".serve", "harness-freshness.json"),
    JSON.stringify({
      status: "blocked",
      have: "0.7.1",
      reason: "update failed",
      wrote: Date.now() + 5000,
    })
  );
  assert.strictEqual(
    agyStatusline.renderStatusLine({ cwd: repo }, { noColor: true }),
    "harness v0.7.1 ⚠update failed"
  );

  // Real piped stdin/stdout spawn test of statusline.js.
  const statusScript = path.join(ROOT, "contrib", "agy-global", "statusline.js");
  const piped = spawnSync(process.execPath, [statusScript], {
    input: JSON.stringify({ workspace: { project_dir: repo } }),
    encoding: "utf8",
    env: { ...process.env, NO_COLOR: "1" },
  });
  assert.strictEqual(piped.status, 0, piped.stderr);
  assert.strictEqual(piped.stdout.trim(), "harness v0.7.1 ⚠update failed");

  // --wrap forwards stdin JSON to a custom statusline and appends harness badge.
  const wrapScript = path.join(repo, "custom-bar.js");
  fs.writeFileSync(
    wrapScript,
    [
      'const fs = require("fs");',
      'const raw = fs.readFileSync(0, "utf8");',
      'const d = JSON.parse(raw || "{}");',
      'process.stdout.write("BAR:" + (d.model?.display_name || "none") + "\\n");',
    ].join("\n"),
    "utf8"
  );
  const quotedWrapCmd = `${process.execPath} "${wrapScript}"`;
  const shellArg = `'${quotedWrapCmd.replace(/'/g, "'\\''")}'`;

  const chained = spawnSync(
    "sh",
    ["-c", `"${process.execPath}" "${statusScript}" --wrap ${shellArg}`],
    {
      input: JSON.stringify({ cwd: repo, model: { display_name: "Neon" } }),
      encoding: "utf8",
      env: { ...process.env, NO_COLOR: "1" },
    }
  );
  assert.strictEqual(chained.status, 0, chained.stderr);
  assert.strictEqual(chained.stdout, "BAR:Neon\nharness v0.7.1 ⚠update failed\n");

  // Outside a harness repo, --wrap prints wrapped output verbatim with no harness badge.
  const nonHarnessChained = spawnSync(
    "sh",
    ["-c", `"${process.execPath}" "${statusScript}" --wrap ${shellArg}`],
    {
      input: JSON.stringify({ cwd: nonHarness, model: { display_name: "Neon" } }),
      encoding: "utf8",
      env: { ...process.env, NO_COLOR: "1" },
    }
  );
  assert.strictEqual(nonHarnessChained.status, 0, nonHarnessChained.stderr);
  assert.strictEqual(nonHarnessChained.stdout, "BAR:Neon\n");

  // Wrapped command failure fails open and still renders harness badge.
  const failWrapped = spawnSync(
    process.execPath,
    [statusScript, "--wrap", "/nonexistent/statusline-binary-xyz"],
    {
      input: JSON.stringify({ cwd: repo }),
      encoding: "utf8",
      env: { ...process.env, NO_COLOR: "1" },
    }
  );
  assert.strictEqual(failWrapped.status, 0, failWrapped.stderr);
  assert.strictEqual(failWrapped.stdout.trim(), "harness v0.7.1 ⚠update failed");

  // Recursion guard (HARNESS_STATUSLINE_DEPTH=1) skips invoking wrapped command.
  const recursive = spawnSync(
    process.execPath,
    [statusScript, "--wrap", quotedWrapCmd],
    {
      input: JSON.stringify({ cwd: repo, model: { display_name: "Neon" } }),
      encoding: "utf8",
      env: { ...process.env, NO_COLOR: "1", HARNESS_STATUSLINE_DEPTH: "1" },
    }
  );
  assert.strictEqual(recursive.status, 0, recursive.stderr);
  assert.strictEqual(recursive.stdout.trim(), "harness v0.7.1 ⚠update failed");
});

// ------------------------------------------------------------------ 3. agy-guard full parity

test("agy-guard enforces branch-switch, capacity, state-doc pre-read, shell hygiene, SessionStart housekeeping, guard-events, and Stop fallback checkpoint", () => {
  const repo = tmpdir("agy-parity-");
  initGitFixture(repo, "f-099");
  fs.mkdirSync(path.join(repo, "scripts", "qa"), { recursive: true });
  for (const rel of [
    "scripts/qa/lease-lib.js",
    "scripts/qa/context-guard-core.js",
    "scripts/qa/outline-lib.js",
    "scripts/qa/capacity-lib.js",
    "scripts/qa/command-classifier.js",
    "scripts/qa/checkpoint-fallback.js",
    "scripts/qa/checkpoint-fallback.mjs",
    "scripts/qa/feature-resolver.js",
    "scripts/checkpoint.js",
  ]) {
    fs.copyFileSync(path.join(ROOT, "templates", rel), path.join(repo, rel));
  }
  fs.writeFileSync(path.join(repo, "scripts", "backlog.js"), "// stub\n");
  fs.writeFileSync(path.join(repo, "scripts", "harness-update.js"), "// stub\n");
  fs.writeFileSync(path.join(repo, "scripts", "serve.js"), "// stub\n");
  fs.writeFileSync(path.join(repo, "README.md"), "# base\n");
  execFileSync("git", ["add", "README.md"], { cwd: repo });
  execFileSync("git", ["commit", "-qm", "init"], { cwd: repo });

  // SessionStart prunes dead leases and spawns detached backlog sync + harness-update refresh.
  const dead = spawnSync(process.execPath, ["-e", "process.exit(0)"]);
  leaseLib.writeLease(repo, "stale_dead", { pid: dead.pid });
  const detached = [];
  agyGuard.handleEvent(
    { hookEventName: "SessionStart", conversationId: "par-1", cwd: repo },
    {
      findAgyPid: () => process.pid,
      spawnDetached: (cmd, args) => detached.push(args.join(" ")),
    }
  );
  assert.ok(!fs.existsSync(path.join(repo, ".serve", "sessions", "stale_dead.json")), "dead lease pruned");
  assert.ok(detached.some((s) => /backlog\.js sync/.test(s)), "backlog sync spawned");
  assert.ok(detached.some((s) => /harness-update\.js refresh/.test(s)), "harness-update refresh spawned");

  // Branch-switch guard denies git checkout when another live session shares checkout.
  leaseLib.writeLease(repo, "other_live", { pid: process.pid });
  const swRes = agyGuard.handleEvent(
    {
      hookEventName: "PreToolUse",
      conversationId: "par-1",
      cwd: repo,
      toolCall: { name: "run_command", args: { CommandLine: "git checkout main" } },
    },
    { findAgyPid: () => process.pid }
  );
  assert.strictEqual(swRes.decision, "deny");
  assert.match(swRes.reason, /other_live/);

  // Capacity guard denies heavy command when capacity evaluation fails.
  const capRes = agyGuard.handleEvent(
    {
      hookEventName: "PreToolUse",
      conversationId: "par-1",
      cwd: repo,
      toolCall: { name: "run_command", args: { CommandLine: "npm run dev" } },
    },
    {
      findAgyPid: () => process.pid,
      capacity: {
        classifyHeavy: () => "dev-server",
        isLongLivedHeavy: () => true,
        sample: () => ({ freeMb: 200 }),
        evaluate: () => ({ ok: false, reasons: ["free RAM below floor"] }),
        heavyBlockText: (label) => `CAPACITY BLOCK: ${label}`,
      },
    }
  );
  assert.strictEqual(capRes.decision, "deny");
  assert.match(capRes.reason, /CAPACITY BLOCK: dev-server/);

  // Oversized `.agents/**` state-doc pre-read guard blocks unranged read, allows ranged StartLine/EndLine.
  fs.mkdirSync(path.join(repo, ".agents", "reviews"), { recursive: true });
  const bigDoc = path.join(repo, ".agents", "reviews", "big.md");
  fs.writeFileSync(bigDoc, "# Big Review\n\n## Section 1\n" + "x".repeat(25000) + "\n");
  const bigBlocked = agyGuard.handleEvent(
    {
      hookEventName: "PreToolUse",
      conversationId: "par-1",
      cwd: repo,
      toolCall: { name: "read_file", args: { Path: bigDoc } },
    },
    { findAgyPid: () => process.pid }
  );
  assert.strictEqual(bigBlocked.decision, "deny");
  assert.match(bigBlocked.reason, /Section 1|outline/i);
  assert.match(bigBlocked.reason, /read_file\(Path: "[^"]*big\.md", StartLine: 3, EndLine: 5\)/);
  assert.match(bigBlocked.reason, /node scripts\/qa\/outline\.js \.agents\/reviews\/big\.md/);
  assert.doesNotMatch(bigBlocked.reason, /read\(filePath:|offset:/);

  const bigRanged = agyGuard.handleEvent(
    {
      hookEventName: "PreToolUse",
      conversationId: "par-1",
      cwd: repo,
      toolCall: { name: "read_file", args: { Path: bigDoc, StartLine: 1, EndLine: 20 } },
    },
    { findAgyPid: () => process.pid }
  );
  assert.deepStrictEqual(bigRanged, { decision: "allow" }, "ranged read_file is allowed");

  // Shell hygiene blocks bare `cat` and `sleep 5; grep ...` unless AGENT_GUARD_TOOLBLOCK=0.
  const catRes = agyGuard.handleEvent(
    {
      hookEventName: "PreToolUse",
      conversationId: "par-1",
      cwd: repo,
      toolCall: { name: "run_command", args: { CommandLine: "cat README.md" } },
    },
    { findAgyPid: () => process.pid, env: {} }
  );
  assert.strictEqual(catRes.decision, "deny");
  assert.match(catRes.reason, /TOOL BLOCK/);
  assert.match(catRes.reason, /`read_file`/);
  assert.doesNotMatch(catRes.reason, /`Read`|`offset`\/`limit`/);

  const sleepRes = agyGuard.handleEvent(
    {
      hookEventName: "PreToolUse",
      conversationId: "par-1",
      cwd: repo,
      toolCall: { name: "run_command", args: { CommandLine: "sleep 10; grep ok out.log" } },
    },
    { findAgyPid: () => process.pid, env: {} }
  );
  assert.strictEqual(sleepRes.decision, "deny");
  assert.match(sleepRes.reason, /polling/i);
  assert.match(sleepRes.reason, /`node scripts\/wait-for\.js`/);
  assert.doesNotMatch(sleepRes.reason, /the `wait` tool/);

  const catOptOut = agyGuard.handleEvent(
    {
      hookEventName: "PreToolUse",
      conversationId: "par-1",
      cwd: repo,
      toolCall: { name: "run_command", args: { CommandLine: "cat README.md" } },
    },
    { findAgyPid: () => process.pid, env: { AGENT_GUARD_TOOLBLOCK: "0" } }
  );
  assert.deepStrictEqual(
    catOptOut,
    { decision: "allow" },
    "AGENT_GUARD_TOOLBLOCK=0 disables hygiene block"
  );

  // Stop writes a deterministic fallback checkpoint for branch feature F-099 + guard-events.jsonl recorded.
  agyGuard.handleEvent(
    {
      hookEventName: "Stop",
      conversationId: "par-1",
      cwd: repo,
      fullyIdle: true,
      terminationReason: "NO_TOOL_CALL",
    },
    { findAgyPid: () => process.pid, spawnDetached: () => {} }
  );
  const handoff = path.join(repo, ".agents", "handoffs", "F-099.md");
  assert.ok(fs.existsSync(handoff), "Stop wrote fallback checkpoint for F-099");
  assert.match(fs.readFileSync(handoff, "utf8"), /agy_par-1/);

  const eventsFile = path.join(repo, ".agents", "guard-events.jsonl");
  assert.ok(fs.existsSync(eventsFile), "guard-events.jsonl written");
  const eventsText = fs.readFileSync(eventsFile, "utf8");
  assert.match(eventsText, /"kind":"branch-switch"/);
  assert.match(eventsText, /"kind":"capacity"/);
  assert.match(eventsText, /"kind":"auto-checkpoint"/);

  // Real agy PreToolUse stdin/stdout shapes: allowed read_file/run_command and a
  // denied command with a non-empty reason.
  const hookScript = path.join(
    ROOT,
    "templates",
    ".agents",
    "plugins",
    "agent-harness",
    "hooks",
    "agy-guard.js"
  );
  const pipedRead = spawnSync(process.execPath, [hookScript], {
    input: JSON.stringify({
      hookEventName: "PreToolUse",
      conversationId: "pipe-par",
      cwd: repo,
      workspacePaths: [repo],
      stepIdx: 2,
      toolCall: {
        name: "read_file",
        args: { Path: path.join(repo, "README.md"), StartLine: 1, EndLine: 5 },
      },
    }),
    encoding: "utf8",
  });
  assert.strictEqual(pipedRead.status, 0, pipedRead.stderr);
  assert.deepStrictEqual(JSON.parse(pipedRead.stdout), { decision: "allow" });

  const pipedRun = spawnSync(process.execPath, [hookScript], {
    input: JSON.stringify({
      hookEventName: "PreToolUse",
      conversationId: "pipe-par",
      cwd: repo,
      workspacePaths: [repo],
      stepIdx: 4,
      toolCall: {
        name: "run_command",
        args: { CommandLine: "git status", Cwd: repo, WaitMsBeforeAsync: 5000 },
      },
    }),
    encoding: "utf8",
  });
  assert.strictEqual(pipedRun.status, 0, pipedRun.stderr);
  assert.deepStrictEqual(JSON.parse(pipedRun.stdout), { decision: "allow" });

  const pipedDeny = spawnSync(process.execPath, [hookScript], {
    input: JSON.stringify({
      hookEventName: "PreToolUse",
      conversationId: "pipe-par",
      cwd: repo,
      toolCall: { name: "run_command", args: { CommandLine: "sudo id" } },
    }),
    encoding: "utf8",
  });
  assert.strictEqual(pipedDeny.status, 0, pipedDeny.stderr);
  const denyJson = JSON.parse(pipedDeny.stdout);
  assert.strictEqual(denyJson.decision, "deny");
  assert.ok(denyJson.reason.trim().length > 0);

  // Main-checkout edit block on agy emits `git -C <worktree>` instead of `set \`workdir\``.
  const mainRepo = tmpdir("agy-main-dialect-");
  initGitFixture(mainRepo, "main");
  fs.writeFileSync(path.join(mainRepo, "README.md"), "# main\n");
  execFileSync("git", ["add", "README.md"], { cwd: mainRepo });
  execFileSync("git", ["commit", "-qm", "init"], { cwd: mainRepo });
  const mainDeny = agyGuard.handleEvent(
    {
      hookEventName: "PreToolUse",
      conversationId: "dial-1",
      cwd: mainRepo,
      toolCall: { name: "edit_file", args: { Path: path.join(mainRepo, "src", "index.js") } },
    },
    { findAgyPid: () => process.pid }
  );
  assert.strictEqual(mainDeny.decision, "deny");
  assert.match(mainDeny.reason, /git -C <worktree>/);
  assert.doesNotMatch(mainDeny.reason, /set `workdir`/);

  // Deployed agy-guard.js matches templates/.agents/plugins/agent-harness/hooks/agy-guard.js byte-for-byte.
  assert.ok(
    fs.readFileSync(path.join(ROOT, ".agents", "plugins", "agent-harness", "hooks", "agy-guard.js")).equals(
      fs.readFileSync(path.join(ROOT, "templates", ".agents", "plugins", "agent-harness", "hooks", "agy-guard.js"))
    ),
    "deployed .agents/plugins/agent-harness/hooks/agy-guard.js matches templates/"
  );
});
