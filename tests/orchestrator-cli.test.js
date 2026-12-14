"use strict";
/* CLI contract for orchestrate: plan parsing, enqueue, admit, work, land, why. */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const CLI = path.join(__dirname, "..", "templates", "scripts", "orchestrator.js");
const ROOT = path.join(__dirname, "..");
const cli = require(CLI);
const store = require(path.join(ROOT, "templates", "scripts", "qa", "orchestrator-store"));

function repo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orch-cli-"));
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
function run(cwd, args, env = {}) {
  return spawnSync(process.execPath, [CLI, ...args], {
    cwd,
    encoding: "utf8",
    env: { ...process.env, ...env },
  });
}
function seed(dir, id = "F-1") {
  fs.mkdirSync(path.join(dir, ".agents", "handoffs"), { recursive: true });
  fs.mkdirSync(path.join(dir, ".agents", "qa-plans"), { recursive: true });
  fs.writeFileSync(path.join(dir, ".agents", "orchestrator.json"), JSON.stringify({ enabled: true }));
  fs.writeFileSync(path.join(dir, ".agents", "handoffs", `${id}.md`), "# handoff\n");
  fs.writeFileSync(path.join(dir, ".agents", "qa-plans", `${id}.md`), "# qa\n");
}
function boardScript(dir, source) {
  fs.mkdirSync(path.join(dir, "scripts"), { recursive: true });
  fs.writeFileSync(path.join(dir, "scripts", "backlog.js"), source);
}

test("status --json is bounded and writes nothing", () => {
  const dir = repo();
  const r = run(dir, ["status", "--json"]);
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.equal(out.enabled, false);
  assert.deepEqual(out.warnings, []);
  assert.ok(out.capacity);
  assert.equal(fs.existsSync(path.join(dir, ".serve", "orchestrator", "state.json")), false);
});

test("plan --json works with no board and mutates nothing", () => {
  const dir = repo();
  const r = run(dir, ["plan", "--json"]);
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.equal(out.enabled, false);
  assert.deepEqual(out.rows, []);
  assert.equal(fs.existsSync(path.join(dir, ".serve")), false);
});

test("board parser reads the sectioned document and excludes archive/frozen", () => {
  const dir = repo();
  boardScript(
    dir,
    "console.log(JSON.stringify({epics:[],active:[],inprogress:[{id:'F-1',epic:'e',task:'one',handoff:'h'}],queued:[{id:'F-2',priority:'P1',epic:'e',task:'two',evidence:'ev',dependsOn:'F-1'}],open:[{id:'F-3',priority:'P3',epic:'e',task:'three',evidence:'?',dependsOn:'?'}],frozen:[{id:'F-4',task:'four'}],archive:[{id:'F-5',task:'five',closed:'shipped'}]}));"
  );
  const rows = cli.boardRows(dir);
  const byId = Object.fromEntries(rows.map((r) => [r.id, r]));
  assert.deepEqual(rows.map((r) => r.id).sort(), ["F-1", "F-2", "F-3"]);
  assert.deepEqual(rows.map((r) => r.section).sort(), ["inprogress", "open", "queued"]);
  assert.equal(byId["F-2"].dependsOn, "F-1");
  assert.equal(byId["F-2"].priority, "P1");

  const plan = JSON.parse(run(dir, ["plan", "--json"]).stdout);
  assert.deepEqual(plan.rows.map((r) => r.feature).sort(), ["F-1", "F-2", "F-3"]);
});

test("board parser keeps array/{rows} compatibility and tolerates malformed output", () => {
  const dir = repo();
  boardScript(dir, "console.log(JSON.stringify([{id:'A',task:'a'}]));");
  assert.deepEqual(cli.boardRows(dir).map((r) => r.id), ["A"]);

  boardScript(dir, "console.log(JSON.stringify({rows:[{id:'B',task:'b'}]}));");
  assert.deepEqual(cli.boardRows(dir).map((r) => r.id), ["B"]);

  boardScript(dir, "console.log('warning: board service slow');");
  assert.deepEqual(cli.boardRows(dir), []);

  boardScript(dir, "console.log('warning: board service slow'); console.log(JSON.stringify({open:[{id:'F-9'}]}));");
  assert.deepEqual(cli.boardRows(dir).map((r) => r.id), ["F-9"]);
});

test("why for an unknown job exits 2 with a machine-readable code", () => {
  const dir = repo();
  const r = run(dir, ["why", "F-999", "--json"]);
  assert.equal(r.status, 2);
  assert.equal(JSON.parse(r.stdout).code, "not_found");
});

test("enqueue refuses when the feature flag is off", () => {
  const dir = repo();
  const r = run(dir, ["enqueue", "--feature", "F-1", "--owns", "src/a.js"]);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /flag is OFF/);
});

test("enqueue creates a queued implement job; work and land refuse it before admission", () => {
  const dir = repo();
  seed(dir);
  const ok = run(dir, ["enqueue", "--feature", "F-1", "--owns", "src/a.js"]);
  assert.equal(ok.status, 0, ok.stderr);
  const job = JSON.parse(ok.stdout).job;
  assert.equal(job.state, "queued");
  assert.equal(job.phase, "implement");
  assert.deepEqual(job.owned, ["src/a.js"]);

  const work = run(dir, ["work", "--feature", "F-1"]);
  assert.equal(work.status, 2);
  assert.match(work.stderr, /is queued, not admitted — run orchestrator admit first/);

  const land = run(dir, ["land", "--dry-run", "--json"]);
  assert.equal(land.status, 2);
  assert.match(land.stderr, /no ready job/);

  const status = JSON.parse(run(dir, ["status", "--json"]).stdout);
  assert.equal(status.counts.queued, 1);
  assert.equal(status.queue[0].feature, "F-1");
});

test("admit claims an eligible queued job, then work reaches ready and land sees it", () => {
  const dir = repo();
  seed(dir);
  assert.equal(run(dir, ["enqueue", "--feature", "F-1", "--owns", "src/a.js"]).status, 0);

  const dry = run(dir, ["admit", "--dry-run", "--json"]);
  assert.equal(dry.status, 0, dry.stderr);
  const dryOut = JSON.parse(dry.stdout);
  assert.equal(dryOut.dryRun, true);
  assert.deepEqual(dryOut.admitted.map((a) => a.id), ["F-1:implement"]);
  assert.equal(store.readState(dir).jobs["F-1:implement"].state, "queued", "dry run must not write");

  const admitted = run(dir, ["admit", "--json"]);
  assert.equal(admitted.status, 0, admitted.stderr);
  assert.deepEqual(JSON.parse(admitted.stdout).admitted.map((a) => a.id), ["F-1:implement"]);
  assert.equal(store.readState(dir).jobs["F-1:implement"].state, "admitted");

  const bin = fs.mkdtempSync(path.join(os.tmpdir(), "orch-bin-"));
  fs.writeFileSync(path.join(bin, "opencode"), "#!/bin/sh\nmkdir -p src\necho ok > src/a.js\nexit 0\n", { mode: 0o755 });
  const worked = run(dir, ["work", "--feature", "F-1", "--runtime", "opencode"], {
    PATH: `${bin}${path.delimiter}${process.env.PATH}`,
  });
  assert.equal(worked.status, 0, worked.stderr);
  assert.equal(JSON.parse(worked.stdout).state, "ready");
  assert.equal(store.readState(dir).jobs["F-1:implement"].state, "ready");

  const land = run(dir, ["land", "--dry-run", "--json"]);
  assert.equal(land.status, 0, land.stderr);
  assert.equal(JSON.parse(land.stdout).job.feature, "F-1");

  const why = JSON.parse(run(dir, ["why", "F-1", "--json"]).stdout);
  assert.equal(why.state, "ready");
  assert.equal(why.code, "ready_to_land");
});

test("why reports a ready design job as ready to advance, not to land", () => {
  const dir = repo();
  seed(dir);
  store.createJob(dir, {
    feature: "F-5",
    phase: "design",
    state: "ready",
    priority: "P2",
    owned: [".agents/features/f-5/**", ".agents/qa-plans/F-5.md", ".agents/handoffs/F-5.md"],
  });

  const why = JSON.parse(run(dir, ["why", "F-5", "--json"]).stdout);
  assert.equal(why.state, "ready");
  assert.equal(why.code, "ready_to_advance");
  assert.match(why.sentence, /advance/);

  /* The lander refuses it, so `why` must not promise a landing. */
  const land = run(dir, ["land", "--dry-run", "--json"]);
  assert.equal(land.status, 2);
  assert.match(land.stderr, /no ready job/);
});

test("admit refuses a paused scheduler and reports the reason code", () => {
  const dir = repo();
  seed(dir);
  assert.equal(run(dir, ["enqueue", "--feature", "F-1", "--owns", "src/a.js"]).status, 0);
  assert.equal(run(dir, ["pause", "--reason", "funds", "--detail", "insufficient balance"]).status, 0);

  const r = run(dir, ["admit", "--json"]);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /scheduler paused \(provider_funds\)/);
  const out = JSON.parse(r.stdout);
  assert.equal(out.blocked.find((b) => b.id === "F-1:implement").code, "provider_funds");
  assert.equal(store.readState(dir).jobs["F-1:implement"].state, "queued");
});

test("an operator pause refuses enqueue, admit, work and run without mutating the queue", () => {
  const dir = repo();
  seed(dir);
  assert.equal(run(dir, ["enqueue", "--feature", "F-1", "--owns", "src/a.js"]).status, 0);
  assert.equal(run(dir, ["pause", "--reason", "operator", "--detail", "paused from the tab"]).status, 0);
  assert.equal(store.readState(dir).paused.reason, "operator");

  const enqueue = run(dir, ["enqueue", "--feature", "F-2", "--owns", "src/b.js"]);
  assert.equal(enqueue.status, 2);
  assert.match(enqueue.stderr, /scheduler paused \(operator\)/);
  assert.equal(store.readState(dir).jobs["F-2:implement"], undefined);

  const admit = run(dir, ["admit", "--json"]);
  assert.equal(admit.status, 2);
  assert.match(admit.stderr, /scheduler paused \(operator\)/);
  assert.equal(store.readState(dir).jobs["F-1:implement"].state, "queued");

  const loop = run(dir, ["run", "--json"]);
  assert.equal(loop.status, 0);
  const out = JSON.parse(loop.stdout);
  assert.equal(out.log[0].action, "stop");
  assert.equal(out.log[0].code, "paused");
  assert.equal(out.log[0].reason, "operator");

  assert.equal(run(dir, ["resume"]).status, 0);
  assert.equal(run(dir, ["admit", "--json"]).status, 0);
  assert.equal(run(dir, ["pause", "--reason", "operator"]).status, 0);
  const work = run(dir, ["work", "--feature", "F-1"]);
  assert.equal(work.status, 2);
  assert.match(work.stderr, /scheduler paused \(operator\)/);
  assert.equal(store.readState(dir).jobs["F-1:implement"].state, "admitted");
});

test("status warns about a legacy ready-enqueue job and requeue migrates it", () => {
  const dir = repo();
  seed(dir);
  fs.writeFileSync(path.join(dir, ".agents", "orchestrator.json"), JSON.stringify({ enabled: true }));
  store.createJob(
    dir,
    { feature: "F-7", phase: "ready", state: "ready", priority: "P2", owned: ["src/a.js"] },
    { now: 1000 }
  );

  const status = JSON.parse(run(dir, ["status", "--json"]).stdout);
  assert.equal(status.warnings[0].code, "legacy_ready_job");
  assert.equal(status.warnings[0].feature, "F-7");

  const requeued = run(dir, ["requeue", "--feature", "F-7", "--json"]);
  assert.equal(requeued.status, 0, requeued.stderr);
  assert.equal(JSON.parse(requeued.stdout).job.state, "queued");
  assert.equal(store.readState(dir).jobs["F-7:ready"].state, "queued");
  assert.deepEqual(JSON.parse(run(dir, ["status", "--json"]).stdout).warnings, []);
});

test("scout journals a read-only prep job scoped to feature docs", () => {
  const dir = repo();
  fs.mkdirSync(path.join(dir, ".agents", "features", "f-1"), { recursive: true });
  fs.writeFileSync(path.join(dir, ".agents", "features", "f-1", "meta.json"), JSON.stringify({ id: "F-1" }));
  fs.writeFileSync(path.join(dir, ".agents", "orchestrator.json"), JSON.stringify({ enabled: true }));

  const dry = run(dir, ["scout", "--feature", "F-1", "--dry-run", "--json"]);
  assert.equal(dry.status, 0, dry.stderr);
  assert.equal(JSON.parse(dry.stdout).owned[0], ".agents/features/f-1/**");

  const ok = run(dir, ["scout", "--feature", "F-1", "--json"]);
  assert.equal(ok.status, 0, ok.stderr);
  const job = JSON.parse(ok.stdout).job;
  assert.equal(job.id, "F-1:prep");
  assert.equal(job.state, "queued");
  assert.equal(job.worker, "scout");
  assert.equal(job.readOnly, true);
  assert.deepEqual(job.artifacts, [".agents/features/f-1/**"]);

  const status = JSON.parse(run(dir, ["status", "--json"]).stdout);
  assert.equal(status.scouts.queued[0].id, "F-1:prep");

  const bad = run(dir, ["scout", "--feature", "F-2", "--owns", "src/a.js"]);
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /feature docs/);
});

test("dry-run enqueue never creates a journal", () => {
  const dir = repo();
  const r = run(dir, ["enqueue", "--feature", "F-1", "--owns", "src/a.js", "--dry-run"]);
  assert.equal(r.status, 2); // missing handoff/QA plan is still reported
  assert.equal(fs.existsSync(path.join(dir, ".serve", "orchestrator", "state.json")), false);
});

test("the deployed CLI path exists upstream in templates", () => {
  assert.ok(fs.existsSync(CLI));
  assert.ok(fs.existsSync(path.join(ROOT, "templates", "scripts", "qa", "orchestrator-lib.js")));
});

test("take rejects an empty brief before any disk or board mutation", () => {
  const dir = repo();
  seed(dir);
  boardScript(
    dir,
    "const fs=require('fs'); const cmd=process.argv[2]; if(cmd==='list') console.log(JSON.stringify({open:[{id:'F-1',priority:'P2',task:''}]})); else if(cmd==='take') fs.writeFileSync('.claim','x');"
  );
  const r = run(dir, ["take", "--feature", "F-1", "--worktree", dir, "--json"]);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /empty brief/);
  assert.equal(fs.existsSync(path.join(dir, ".claim")), false);
  assert.equal(fs.existsSync(path.join(dir, ".agents", "features", "f-1")), false);
  assert.equal(fs.existsSync(path.join(dir, ".serve", "orchestrator", "state.json")), false);
});

test("take distinguishes a board read failure (exit 1) and retries once", () => {
  const dir = repo();
  seed(dir);
  const countFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "orch-board-count-")), "board-count.txt");
  boardScript(
    dir,
    `const fs=require("fs"); const cmd=process.argv[2]; const f=${JSON.stringify(countFile)}; const n=fs.existsSync(f)?Number(fs.readFileSync(f,'utf8')):0; if(cmd==='list'){fs.writeFileSync(f,String(n+1)); if(n===0){console.error('transient'); process.exit(1);} console.log(JSON.stringify({open:[{id:'F-1',priority:'P2',task:'one'}]}));} else if(cmd==='take'){process.exit(0);}`
  );
  const retried = run(dir, ["take", "--feature", "F-1", "--worktree", dir, "--json"]);
  assert.equal(retried.status, 0, retried.stderr + retried.stdout);
  assert.equal(fs.readFileSync(countFile, "utf8"), "2");

  const dir2 = repo();
  seed(dir2);
  boardScript(dir2, "process.exit(1);");
  const failed = run(dir2, ["take", "--feature", "F-1", "--worktree", dir2, "--json"]);
  assert.equal(failed.status, 1);
  assert.match(failed.stderr, /board read failed/);
  assert.equal(fs.existsSync(path.join(dir2, ".serve", "orchestrator", "state.json")), false);
});

test("take aborts with exit 2 when claimRow fails and mutates nothing", () => {
  const dir = repo();
  seed(dir);
  boardScript(
    dir,
    "const cmd=process.argv[2]; if(cmd==='list') console.log(JSON.stringify({open:[{id:'F-1',priority:'P2',task:'one'}]})); else if(cmd==='take'){console.error('board unavailable'); process.exit(1);}"
  );
  const r = run(dir, ["take", "--feature", "F-1", "--worktree", dir, "--json"]);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /board claim failed/);
  assert.equal(fs.existsSync(path.join(dir, ".agents", "features", "f-1")), false);
  assert.equal(fs.existsSync(path.join(dir, ".serve", "orchestrator", "state.json")), false);
});

test("retry --reason reopens a quarantined job with a new hypothesis", () => {
  const dir = repo();
  seed(dir);
  store.createJob(dir, {
    feature: "F-3",
    phase: "implement",
    state: "quarantined",
    priority: "P2",
    owned: ["src/a.js"],
    worktree: dir,
    attempts: 1,
    code: "policy_violation",
  });
  const noReason = run(dir, ["retry", "--feature", "F-3", "--json"]);
  assert.equal(noReason.status, 2);
  const ok = run(dir, ["retry", "--feature", "F-3", "--reason", "re-ran with fixed owned globs", "--json"]);
  assert.equal(ok.status, 0, ok.stderr + ok.stdout);
  const out = JSON.parse(ok.stdout);
  assert.equal(out.retried, true);
  const job = store.readState(dir).jobs["F-3:implement"];
  assert.equal(job.state, "retry_wait");
  assert.equal(job.hypothesis, "re-ran with fixed owned globs");
});
