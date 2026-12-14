"use strict";
/* F-181 Phase 1/2 — unattended factory closure, policy-gated auto-land,
 * T3-floor park, needs_input + retry --answer, policy revert/quarantine and
 * verify->builder repair with changed-diff invariant. */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn, spawnSync } = require("node:child_process");

const ROOT = path.resolve(__dirname, "..");
const CLI = path.join(ROOT, "templates", "scripts", "orchestrator.js");
const store = require(path.join(ROOT, "templates", "scripts", "qa", "orchestrator-store"));

function tmp(prefix = "orch-e2e-") {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}
function git(cwd, args) {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr || r.stdout}`);
  return (r.stdout || "").trim();
}

function baseRepo(extra = {}) {
  const dir = tmp();
  git(dir, ["init", "-q"]);
  git(dir, ["config", "user.email", "test@example.com"]);
  git(dir, ["config", "user.name", "test"]);
  fs.writeFileSync(path.join(dir, "README.md"), "# fixture\n");
  fs.writeFileSync(path.join(dir, ".gitignore"), ".serve/\nscripts/backlog.js\n");
  fs.mkdirSync(path.join(dir, ".agents"), { recursive: true });
  fs.writeFileSync(path.join(dir, ".agents", "orchestrator.json"), JSON.stringify({ enabled: true, deploy: false }));
  fs.mkdirSync(path.join(dir, "scripts"), { recursive: true });
  fs.writeFileSync(
    path.join(dir, "scripts", "finalize.js"),
    `const fs = require("fs");\nfs.writeFileSync("finalize-ran.txt", "ok\\n");\nprocess.exit(${extra.finalizeStatus || 0});\n`
  );
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "fixture", scripts: { "test:quick": "node gate.js" } }, null, 2));
  fs.writeFileSync(
    path.join(dir, "gate.js"),
    `const fs = require("fs");\nconst src = fs.existsSync("src/a.js") ? fs.readFileSync("src/a.js","utf8") : "";\nif (!src.includes("v2") && !src.includes("pass")) { console.error("gate failed: expected v2"); process.exit(1); }\nconsole.log("gate ok");\n`
  );
  if (extra.rows) {
    fs.writeFileSync(
      path.join(dir, "scripts", "backlog.js"),
      `#!/usr/bin/env node\nconst fs=require("fs"),path=require("path");\nconst cmd=process.argv[2];\nif(cmd==="list"){console.log(JSON.stringify({queued:${JSON.stringify(extra.rows)}}));}\nelse if(cmd==="take"){fs.writeFileSync(path.join(path.dirname(__filename),"claimed.txt"),process.argv[3]||"");process.exit(0);}\nelse process.exit(0);\n`
    );
    fs.chmodSync(path.join(dir, "scripts", "backlog.js"), 0o755);
  }
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-qm", "base"]);
  return dir;
}

function fakeRuntimeBin(mode = "full") {
  const bin = tmp("orch-bin-");
  const script = `#!/usr/bin/env node
const fs = require("fs");
const path = require("path");
const argv = process.argv.slice(2);
const prompt = argv[argv.length - 1] || "";
function write(rel, content) {
  fs.mkdirSync(path.dirname(rel), { recursive: true });
  fs.writeFileSync(rel, content);
}
if (${JSON.stringify(mode)} === "needs-input") {
  console.log(JSON.stringify({ result: "needs_input", files_changed: [], evidence: "need answer", deferred_risks: [], blocker: { kind: "missing_context", question: "Which greeting?", attempted: ["README.md", "src/a.js"] } }));
  process.exit(0);
}
if (${JSON.stringify(mode)} === "policy") {
  if (/bounded builder/.test(prompt)) {
    write("src/a.js", "module.exports = 'ok';\\n");
    write("src/out-of-scope.js", "module.exports = 'bad';\\n");
  }
  console.log(JSON.stringify({ result: "ready", files_changed: [], evidence: "done", deferred_risks: [] }));
  process.exit(0);
}
if (/consolidated spec author/.test(prompt)) {
  write(".agents/features/f-1/intent.md", "# F-1 — Greeting\\n\\nstatus: proposed\\n\\n## Actor(s)\\n\\nCLI operators.\\n\\n## Need\\n\\nThey need a greeting.\\n\\n## Outcome\\n\\nA deterministic greeting is printed.\\n\\n## Acceptance criteria\\n\\n- The greeting command prints the expected value.\\n");
  write(".agents/features/f-1/plan.md", "# F-1 — plan\\n\\nstatus: planned\\n\\n## Value-first sequence\\n\\n1. Implement the greeting in src/a.js.\\n\\n## Owned files\\n\\n- \\u0060src/a.js\\u0060\\n\\n## Product concepts applied\\n\\n- Trust from evidence: verifier checks src/a.js.\\n");
  write(".agents/qa-plans/F-1.md", "# QA plan — F-1\\n\\n## Coverage map\\n\\n- src/a.js -> gate.js (greeting assertion)\\n\\n## Parallel-surface & variant audit\\n\\n- audited: single-surface script.\\n\\n## Test budget\\n\\n- wall-clock: under 30s\\n- teardown: temp repo cleanup\\n- tier: test:quick\\n\\n## Oracle & owner\\n\\n- independent oracle: gate.js output\\n- single owner: orchestrator-factory-e2e.test.js\\n\\n## Test-design self-check\\n\\n- [x] T1 bounded wall-clock and hermetic temp dirs\\n");
} else if (/bounded builder/.test(prompt)) {
  if (/REPAIR TURN/.test(prompt) && ${JSON.stringify(mode)} !== "identical-repair") {
    write("src/a.js", "module.exports = 'v2';\\n");
  } else {
    write("src/a.js", "module.exports = 'v1';\\n");
  }
} else if (${JSON.stringify(mode)} === "identical-repair") {
  write("src/a.js", "module.exports = 'v1';\\n");
}
console.log(JSON.stringify({ result: "ready", files_changed: ["src/a.js"], evidence: "wrote greeting", deferred_risks: [] }));
`;
  const file = path.join(bin, "opencode");
  fs.writeFileSync(file, script, { mode: 0o755 });
  return bin;
}

function run(cwd, args, bin) {
  const heavyLock = path.join(os.tmpdir(), `orch-e2e-heavy-${process.pid}.lock`);
  try {
    fs.rmSync(heavyLock, { force: true });
  } catch (_) {}
  return spawnSync(process.execPath, [CLI, ...args], {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      AGENT_HEAVY_LOCK: heavyLock,
      ...(bin ? { PATH: `${bin}${path.delimiter}${process.env.PATH}` } : {}),
    },
    timeout: 60000,
  });
}

test("unattended run auto-takes a Queued T1 row, repairs verify, and auto-lands", { timeout: 60000 }, () => {
  const rows = [{ id: "F-1", priority: "P2", task: "add greeting", evidence: "prints expected value" }];
  const dir = baseRepo({ rows });
  const bin = fakeRuntimeBin("full");
  const res = run(dir, ["run", "--unattended", "--json"], bin);
  assert.equal(res.status, 0, res.stderr + "\n" + res.stdout);
  const state = store.readState(dir);
  assert.equal(state.jobs["F-1:design"].state, "done");
  assert.equal(state.jobs["F-1:implement"].state, "done");
  assert.equal(state.jobs["F-1:verify"].state, "done");
  assert.equal(state.jobs["F-1:deploy"], undefined);
  const wt = state.jobs["F-1:implement"].worktree;
  assert.ok(fs.existsSync(path.join(wt, "finalize-ran.txt")), "finalize stub executed");
  assert.match(fs.readFileSync(path.join(wt, "src", "a.js"), "utf8"), /v2/);
  const events = store.readEvents(dir);
  assert.ok(events.some((e) => e.type === "transition" && e.to === "landed"));
});

test("a hardcoded T3-floor diff is elevated and parked for land approval with exit 2", { timeout: 30000 }, () => {
  const dir = baseRepo();
  const baseSha = git(dir, ["rev-parse", "HEAD"]);
  fs.mkdirSync(path.join(dir, ".github", "workflows"), { recursive: true });
  fs.writeFileSync(path.join(dir, ".github", "workflows", "ci.yml"), "name: ci\n");
  store.createJob(dir, {
    feature: "F-9",
    phase: "verify",
    state: "ready",
    priority: "P2",
    worktree: dir,
    branch: git(dir, ["rev-parse", "--abbrev-ref", "HEAD"]),
    baseSha,
    owned: [".github/workflows/ci.yml"],
    risk: "low",
    tier: "T1",
    gate: "test:quick",
  });
  const res = run(dir, ["run", "--unattended", "--json"]);
  assert.equal(res.status, 2, res.stdout + res.stderr);
  const out = JSON.parse(res.stdout);
  assert.equal(out.code, "no_progress");
  assert.ok(out.blocking.some((b) => b.code === "awaiting_land_approval"));
  const job = store.readState(dir).jobs["F-9:verify"];
  assert.equal(job.awaiting_land_approval, true);
  assert.equal(job.effectiveTier, "T3");
  assert.equal(fs.existsSync(path.join(dir, "finalize-ran.txt")), false);
});

test("needs_input parks only the job and orchestrator retry --answer resumes preserving step", { timeout: 30000 }, () => {
  const dir = baseRepo();
  const bin = fakeRuntimeBin("needs-input");
  const baseSha = git(dir, ["rev-parse", "HEAD"]);
  const job = store.createJob(dir, {
    feature: "F-1",
    phase: "design",
    state: "queued",
    priority: "P2",
    worktree: dir,
    branch: git(dir, ["rev-parse", "--abbrev-ref", "HEAD"]),
    baseSha,
    owned: [".agents/features/f-1/**", ".agents/qa-plans/F-1.md", ".agents/handoffs/F-1.md"],
    worker: "design",
    steps: ["spec"],
    step: 0,
    risk: "low",
    tier: "T1",
    kind: "feature",
  }).job;
  assert.equal(run(dir, ["admit", "--feature", "F-1", "--json"], bin).status, 0);
  const worked = run(dir, ["work", "--feature", "F-1", "--json"], bin);
  assert.equal(worked.status, 2, worked.stderr + worked.stdout);
  const parked = store.readState(dir).jobs[job.id];
  assert.equal(parked.state, "failed");
  assert.equal(parked.code, "needs_input");
  assert.equal(parked.operator_attention, true);
  assert.equal(parked.blocker.question, "Which greeting?");
  assert.equal(parked.step, 0);
  const handoff = fs.readFileSync(path.join(dir, ".agents", "handoffs", "F-1.md"), "utf8");
  assert.match(handoff, /Which greeting\?/);

  const retried = run(dir, ["retry", "--feature", "F-1", "--answer", "Use hello", "--json"], bin);
  assert.equal(retried.status, 0, retried.stderr + retried.stdout);
  const resumed = store.readState(dir).jobs[job.id];
  assert.equal(resumed.state, "queued");
  assert.equal(resumed.operator_attention, false);
  assert.equal(resumed.step, 0);
  assert.equal(resumed.answers.length, 1);
  assert.equal(resumed.answers[0].answer, "Use hello");
  assert.match(fs.readFileSync(path.join(dir, ".agents", "handoffs", "F-1.md"), "utf8"), /Use hello/);
});

test("out-of-scope untracked edits are reverted and the job quarantined", { timeout: 30000 }, () => {
  const dir = baseRepo();
  const bin = fakeRuntimeBin("policy");
  const baseSha = git(dir, ["rev-parse", "HEAD"]);
  const job = store.createJob(dir, {
    feature: "F-1",
    phase: "implement",
    state: "queued",
    priority: "P2",
    worktree: dir,
    branch: git(dir, ["rev-parse", "--abbrev-ref", "HEAD"]),
    baseSha,
    owned: ["src/a.js"],
    risk: "low",
    tier: "T1",
    kind: "feature",
  }).job;
  assert.equal(run(dir, ["admit", "--feature", "F-1", "--json"], bin).status, 0);
  const worked = run(dir, ["work", "--feature", "F-1", "--json"], bin);
  assert.equal(worked.status, 2, worked.stderr + worked.stdout);
  const parked = store.readState(dir).jobs[job.id];
  assert.equal(parked.state, "quarantined");
  assert.equal(parked.code, "policy_violation");
  assert.equal(fs.existsSync(path.join(dir, "src", "out-of-scope.js")), false, "unauthorized untracked file removed");
});

test("verify repair with an identical diff hash stops with verify_failed", { timeout: 30000 }, () => {
  const dir = baseRepo();
  fs.mkdirSync(path.join(dir, "src"), { recursive: true });
  fs.writeFileSync(path.join(dir, "src", "a.js"), "module.exports = 'v1';\n");
  git(dir, ["add", "."]);
  git(dir, ["commit", "-qm", "seed v1"]);
  const bin = fakeRuntimeBin("identical-repair");
  const baseSha = git(dir, ["rev-parse", "HEAD"]);
  const job = store.createJob(dir, {
    feature: "F-1",
    phase: "verify",
    state: "queued",
    priority: "P2",
    worktree: dir,
    branch: git(dir, ["rev-parse", "--abbrev-ref", "HEAD"]),
    baseSha,
    owned: ["src/a.js"],
    risk: "low",
    tier: "T1",
    kind: "feature",
    gate: "test:quick",
  }).job;
  assert.equal(run(dir, ["admit", "--feature", "F-1", "--json"], bin).status, 0);
  const worked = run(dir, ["work", "--feature", "F-1", "--json"], bin);
  assert.equal(worked.status, 2, worked.stderr + worked.stdout);
  const failed = store.readState(dir).jobs[job.id];
  assert.equal(failed.state, "failed", JSON.stringify(failed));
  assert.equal(failed.code, "verify_failed");
  assert.match(failed.reason, /identical diff hash/i);
});

test("daemon mode holds a birth-token lease, refuses a second daemon and cleans up on SIGTERM", { timeout: 15000 }, async () => {
  const dir = baseRepo();
  const heavyLock = path.join(os.tmpdir(), `orch-daemon-heavy-${process.pid}.lock`);
  try {
    fs.rmSync(heavyLock, { force: true });
  } catch (_) {}
  const spawnDaemon = () =>
    spawn(process.execPath, [CLI, "run", "--daemon", "--unattended", "--interval", "0.2", "--json"], {
      cwd: dir,
      env: { ...process.env, AGENT_HEAVY_LOCK: heavyLock },
      stdio: ["ignore", "pipe", "pipe"],
    });
  const leaseFile = path.join(dir, ".serve", "orchestrator", "daemon.lease.json");
  const child = spawnDaemon();
  const readyDeadline = Date.now() + 4000;
  while (!fs.existsSync(leaseFile) && Date.now() < readyDeadline) {
    await new Promise((r) => setTimeout(r, 40));
  }
  assert.ok(fs.existsSync(leaseFile), "daemon lease written");
  const rec = JSON.parse(fs.readFileSync(leaseFile, "utf8"));
  assert.equal(rec.pid, child.pid);

  const second = spawnSync(process.execPath, [CLI, "run", "--daemon", "--unattended", "--interval", "0.2", "--json"], {
    cwd: dir,
    encoding: "utf8",
    env: { ...process.env, AGENT_HEAVY_LOCK: heavyLock },
    timeout: 5000,
  });
  assert.equal(second.status, 2);
  assert.match(second.stderr, /daemon lease held/);

  const closed = new Promise((resolve) => child.once("close", (code, signal) => resolve({ code, signal })));
  child.kill("SIGTERM");
  const result = await Promise.race([
    closed,
    new Promise((resolve) => setTimeout(() => resolve({ timeout: true }), 4000)),
  ]);
  if (result.timeout) {
    child.kill("SIGKILL");
    assert.fail("daemon did not exit within 4s of SIGTERM");
  }
  assert.equal(result.code, 0);
  assert.equal(fs.existsSync(leaseFile), false, "daemon lease cleaned up");
});
