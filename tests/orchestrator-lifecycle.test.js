"use strict";
/* F-131 — full lifecycle: take -> design -> advance -> implement -> verify ->
 * land -> deploy. Assertions target CLI exit codes and the journal, never the
 * implementation's internal functions. */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const CLI = path.join(__dirname, "..", "templates", "scripts", "orchestrator.js");
const ROOT = path.join(__dirname, "..");
const store = require(path.join(ROOT, "templates", "scripts", "qa", "orchestrator-store"));
const worker = require(path.join(ROOT, "templates", "scripts", "qa", "orchestrator-worker"));

function repo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orch-life-"));
  const git = (args) => spawnSync("git", args, { cwd: dir, encoding: "utf8" });
  git(["init", "-q"]);
  git(["config", "user.email", "test@example.com"]);
  git(["config", "user.name", "test"]);
  fs.writeFileSync(path.join(dir, "README.md"), "# test\n");
  fs.writeFileSync(path.join(dir, ".gitignore"), ".agents/\n.serve/\nscripts/backlog.js\n");
  git(["add", "."]);
  git(["commit", "-qm", "init"]);
  return dir;
}
function run(cwd, args) {
  return spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: "utf8" });
}
function enable(dir, extra = {}) {
  fs.mkdirSync(path.join(dir, ".agents"), { recursive: true });
  fs.writeFileSync(path.join(dir, ".agents", "orchestrator.json"), JSON.stringify({ enabled: true, ...extra }));
}
function board(dir, rows = [{ id: "F-1", priority: "P2", task: "one" }]) {
  fs.mkdirSync(path.join(dir, "scripts"), { recursive: true });
  fs.writeFileSync(
    path.join(dir, "scripts", "backlog.js"),
    `const cmd = process.argv[2];
if (cmd === "list") console.log(JSON.stringify({ open: ${JSON.stringify(rows)} }));
else process.exit(0);`
  );
}
function docs(dir, id, { risk = "low", plan = "| code | `src/a.js` |" } = {}) {
  const slug = id.toLowerCase();
  const base = path.join(dir, ".agents", "features", slug);
  fs.mkdirSync(base, { recursive: true });
  fs.mkdirSync(path.join(dir, ".agents", "qa-plans"), { recursive: true });
  fs.mkdirSync(path.join(dir, ".agents", "handoffs"), { recursive: true });
  fs.writeFileSync(path.join(base, "intent.md"), `# ${id}\n`);
  fs.writeFileSync(path.join(base, "plan.md"), `# ${id}\n\n${plan}\n`);
  fs.writeFileSync(path.join(base, "tests.md"), `# ${id}\n`);
  if (risk === "high") fs.writeFileSync(path.join(base, "scope.md"), `# ${id}\n`);
  fs.writeFileSync(path.join(dir, ".agents", "qa-plans", `${id}.md`), `# QA ${id}\n`);
  fs.writeFileSync(path.join(dir, ".agents", "handoffs", `${id}.md`), `# ${id}\n`);
}

test("take claims the row, scaffolds docs, writes the handoff and journals a design job", () => {
  const dir = repo();
  enable(dir);
  board(dir);
  const r = run(dir, ["take", "--feature", "F-1", "--worktree", dir, "--json"]);
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.equal(out.taken, true);
  assert.equal(out.job.phase, "design");
  assert.equal(out.job.worker, "design");
  assert.deepEqual(out.job.steps, ["product", "plan", "qa"]);
  assert.equal(out.job.worktree, dir);
  for (const rel of [".agents/features/f-1/intent.md", ".agents/features/f-1/plan.md", ".agents/qa-plans/F-1.md", ".agents/handoffs/F-1.md"]) {
    assert.ok(fs.existsSync(path.join(dir, rel)), `${rel} scaffolded`);
  }
});

test("take ignores its own intake docs in a tracked worktree and claims only after validation", () => {
  const dir = repo();
  /* The shared fixture hides .agents/ from git; real checkouts track it, so the
   * scaffolded docs surface as untracked dirt unless take accounts for them. */
  fs.writeFileSync(path.join(dir, ".gitignore"), ".serve/\nscripts/backlog.js\n");
  enable(dir);
  fs.mkdirSync(path.join(dir, "scripts"), { recursive: true });
  fs.writeFileSync(
    path.join(dir, "scripts", "backlog.js"),
    `const fs = require("fs");
const cmd = process.argv[2];
if (cmd === "list") console.log(JSON.stringify({ open: [{ id: "F-1", priority: "P2", task: "one" }] }));
else if (cmd === "take") fs.appendFileSync(".claim.log", process.argv[3] + "\\n");
else process.exit(0);`
  );
  spawnSync("git", ["add", ".gitignore", ".agents/orchestrator.json"], { cwd: dir });
  spawnSync("git", ["commit", "-qm", "track .agents"], { cwd: dir });

  fs.writeFileSync(path.join(dir, "stray.txt"), "x");
  const refused = run(dir, ["take", "--feature", "F-1", "--worktree", dir, "--json"]);
  assert.equal(refused.status, 2);
  assert.match(refused.stderr, /working tree is not clean/);
  assert.deepEqual(JSON.parse(refused.stdout).failures, ["working tree is not clean (1 path(s))"]);
  assert.equal(fs.existsSync(path.join(dir, ".claim.log")), false, "no claim before validation");

  fs.rmSync(path.join(dir, "stray.txt"));
  const ok = run(dir, ["take", "--feature", "F-1", "--worktree", dir, "--json"]);
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(JSON.parse(ok.stdout).taken, true);
  assert.equal(fs.readFileSync(path.join(dir, ".claim.log"), "utf8").trim(), "F-1");
});

test("deployed orchestrator CLI is byte-identical to the template", () => {
  const template = fs.readFileSync(path.join(ROOT, "templates", "scripts", "orchestrator.js"), "utf8");
  const deployed = fs.readFileSync(path.join(ROOT, "scripts", "orchestrator.js"), "utf8");
  assert.equal(
    deployed,
    template,
    "copy templates/scripts/orchestrator.js to scripts/orchestrator.js after editing the template"
  );
});

test("check is read-only and names the missing artifact and empty owned surface", () => {
  const dir = repo();
  enable(dir);
  docs(dir, "F-1", { plan: "| no owned table |" });
  fs.rmSync(path.join(dir, ".agents", "features", "f-1", "intent.md"));
  const before = fs.readFileSync(path.join(dir, ".agents", "features", "f-1", "plan.md"), "utf8");
  const r = run(dir, ["check", "--feature", "F-1", "--json"]);
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.equal(out.implementReady, false);
  assert.ok(out.reasons.includes("missing_product"));
  assert.ok(out.reasons.includes("missing_owned"));
  assert.equal(fs.readFileSync(path.join(dir, ".agents", "features", "f-1", "plan.md"), "utf8"), before, "no write");
  assert.equal(fs.existsSync(path.join(dir, ".serve", "orchestrator", "state.json")), false, "no journal");
});

test("high-risk advance refuses without approval, then creates the implement job after approve", () => {
  const dir = repo();
  enable(dir, { deploy: false });
  docs(dir, "F-1", { risk: "high" });
  store.createJob(dir, {
    feature: "F-1",
    phase: "design",
    state: "ready",
    risk: "high",
    steps: ["product", "scope", "plan", "qa"],
    owned: [".agents/features/f-1/**", ".agents/qa-plans/F-1.md"],
    worktree: dir,
  });

  const refused = run(dir, ["advance", "--feature", "F-1", "--json"]);
  assert.equal(refused.status, 2, refused.stderr);
  assert.ok(JSON.parse(refused.stdout).actions.some((a) => a.code === "approval_required"));
  assert.equal(store.readState(dir).jobs["F-1:implement"], undefined, "no implement job before approval");

  assert.equal(run(dir, ["approve", "--feature", "F-1", "--kind", "plan"]).status, 0);

  const advanced = run(dir, ["advance", "--feature", "F-1", "--json"]);
  assert.equal(advanced.status, 0, advanced.stderr);
  const state = store.readState(dir);
  assert.ok(state.jobs["F-1:implement"], "implement job created after approval");
  assert.equal(state.jobs["F-1:implement"].state, "queued");
  assert.deepEqual(state.jobs["F-1:implement"].owned, ["src/a.js"]);
  assert.equal(state.jobs["F-1:design"].state, "done");
});

test("run --dry-run makes no journal and mutates nothing", () => {
  const dir = repo();
  enable(dir);
  const r = run(dir, ["run", "--dry-run", "--json"]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(fs.existsSync(path.join(dir, ".serve", "orchestrator", "state.json")), false);
});

test("deploy refuses production and fails the job without pausing or looping", () => {
  const dir = repo();
  enable(dir);
  store.createJob(dir, {
    feature: "F-1",
    phase: "deploy",
    state: "queued",
    worktree: dir,
    deploy: { target: "production" },
  });
  const r = run(dir, ["deploy", "--feature", "F-1", "--json"]);
  assert.equal(r.status, 2, r.stderr);
  const job = store.readState(dir).jobs["F-1:deploy"];
  assert.equal(job.state, "failed");
  assert.equal(job.code, "deploy_failed");
  assert.match(job.reason, /production/);
});

test("workerPlan scopes a design step to its persona via --agent", () => {
  const plan = worker.workerPlan(
    {
      id: "F-1:design",
      feature: "F-1",
      phase: "design",
      state: "admitted",
      worker: "design",
      worktree: "/tmp/wt",
      steps: ["product", "scope", "plan", "qa"],
      step: 1,
    },
    { runtime: "opencode", capacity: { ok: true } }
  );
  assert.equal(plan.ok, true);
  assert.equal(plan.agent, "system-architect");
  assert.ok(plan.invocation.args.includes("--agent"));
  assert.ok(plan.invocation.args.includes("system-architect"));
});

test("verified design artifacts make check implement-ready and advance idempotent", () => {
  const dir = repo();
  enable(dir, { deploy: false });
  docs(dir, "F-1");
  store.createJob(dir, {
    feature: "F-1",
    phase: "design",
    state: "ready",
    risk: "low",
    steps: ["product", "plan", "qa"],
    owned: [".agents/features/f-1/**"],
    worktree: dir,
  });
  assert.equal(JSON.parse(run(dir, ["check", "--feature", "F-1", "--json"]).stdout).implementReady, true);
  assert.equal(run(dir, ["advance", "--feature", "F-1", "--json"]).status, 0);
  const first = store.readState(dir).jobs["F-1:implement"];
  assert.ok(first);
  assert.equal(run(dir, ["advance", "--feature", "F-1", "--json"]).status, 0);
  const second = store.readState(dir).jobs["F-1:implement"];
  assert.equal(JSON.stringify(second.history), JSON.stringify(first.history), "no duplicate implement job");
});

test("advance ignores the design job's own uncommitted artifacts and creates the implement job", () => {
  const dir = repo();
  /* Track .agents so the design docs are real untracked dirt (the default
   * fixture hides them, which would let a broken advance pass). */
  fs.writeFileSync(path.join(dir, ".gitignore"), ".serve/\nscripts/backlog.js\n");
  spawnSync("git", ["add", ".gitignore"], { cwd: dir });
  spawnSync("git", ["commit", "-qm", "track .agents"], { cwd: dir });
  enable(dir, { deploy: false });
  spawnSync("git", ["add", ".agents/orchestrator.json"], { cwd: dir });
  spawnSync("git", ["commit", "-qm", "enable orchestrator"], { cwd: dir });
  docs(dir, "F-1");
  store.createJob(dir, {
    feature: "F-1",
    phase: "design",
    state: "ready",
    risk: "low",
    steps: ["product", "plan", "qa"],
    owned: [".agents/features/f-1/**", ".agents/qa-plans/F-1.md", ".agents/handoffs/F-1.md"],
    worktree: dir,
  });
  const dirty = spawnSync("git", ["status", "--porcelain", "--untracked-files=all"], { cwd: dir, encoding: "utf8" }).stdout;
  assert.match(dirty, /\.agents\/features\/f-1\/intent\.md/, "design docs are untracked dirt before advance");

  const r = run(dir, ["advance", "--feature", "F-1", "--json"]);
  assert.equal(r.status, 0, r.stderr);
  const state = store.readState(dir);
  assert.ok(state.jobs["F-1:implement"], "implement job created despite uncommitted design docs");
  assert.equal(state.jobs["F-1:design"].state, "done");
});
