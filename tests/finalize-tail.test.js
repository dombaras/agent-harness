"use strict";
/*
 * finalize tail migration (F-110) — a persona dispatch can write the feature
 * docs, QA plan and handoff in the shared main checkout while the code lives
 * in the feature worktree. finalize can only commit what its own tree holds,
 * and the post-land prune then destroys the worktree copy, so the docs are
 * silently lost. syncTail must move every untracked tail file into the landing
 * checkout before staging, without overwriting a copy already there.
 */
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const finalize = require("../scripts/finalize.js");

function git(cwd, ...args) {
  const res = spawnSync("git", args, { cwd, encoding: "utf8" });
  assert.strictEqual(res.status, 0, `git ${args.join(" ")} failed: ${res.stderr}`);
  return String(res.stdout || "").trim();
}

function fixture(opts = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "harness-finalize-tail-"));
  const origin = path.join(dir, "origin.git");
  const main = path.join(dir, "main");
  const wt = path.join(dir, "wt");
  spawnSync("git", ["init", "--bare", origin], { encoding: "utf8" });
  fs.mkdirSync(main);
  git(main, "init", "-q");
  git(main, "config", "user.email", "test@example.com");
  git(main, "config", "user.name", "Test");
  git(main, "checkout", "-q", "-b", "main");
  fs.writeFileSync(path.join(main, "README.md"), "base\n");
  git(main, "add", "README.md");
  git(main, "commit", "-qm", "base");
  git(main, "remote", "add", "origin", origin);
  git(main, "push", "-qu", "origin", "main");
  if (opts.ignoreAgents) {
    // The harness source checkout ignores its dogfood `/.agents/` deployment.
    fs.writeFileSync(path.join(main, ".gitignore"), "/.agents/\n");
    git(main, "add", ".gitignore");
    git(main, "commit", "-qm", "ignore dogfood .agents");
  }
  git(main, "worktree", "add", "-q", wt, "-b", "f-110");
  return { dir, main, wt };
}

test("syncTail moves untracked feature docs, QA plan and handoff from the shared checkout", (t) => {
  const f = fixture();
  t.after(() => fs.rmSync(f.dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(f.main, ".agents", "features", "F-110"), { recursive: true });
  fs.writeFileSync(path.join(f.main, ".agents", "features", "F-110", "meta.json"), '{"id":"F-110"}\n');
  fs.writeFileSync(path.join(f.main, ".agents", "features", "F-110", "plan.md"), "# plan\n");
  fs.mkdirSync(path.join(f.main, ".agents", "qa-plans"), { recursive: true });
  fs.writeFileSync(path.join(f.main, ".agents", "qa-plans", "F-110.md"), "# qa\n");
  fs.mkdirSync(path.join(f.main, ".agents", "handoffs"), { recursive: true });
  fs.writeFileSync(path.join(f.main, ".agents", "handoffs", "F-110.md"), "# handoff\n");

  const moved = finalize.syncTail("F-110", { root: f.wt, worktrees: [f.main, f.wt] });

  assert.strictEqual(moved.length, 4, moved.join("\n"));
  const tail = [
    ".agents/features/F-110/meta.json",
    ".agents/features/F-110/plan.md",
    ".agents/qa-plans/F-110.md",
    ".agents/handoffs/F-110.md",
  ];
  for (const rel of tail) {
    assert.ok(fs.existsSync(path.join(f.wt, rel)), `${rel} migrated`);
    assert.ok(!fs.existsSync(path.join(f.main, rel)), `${rel} moved out of the shared checkout`);
  }
  const status = git(f.wt, "status", "--porcelain", "--untracked-files=all");
  assert.match(status, /\?\? \.agents\/features\/F-110\//);
  assert.match(status, /\?\? \.agents\/qa-plans\/F-110\.md/);
  assert.match(status, /\?\? \.agents\/handoffs\/F-110\.md/);
  assert.strictEqual(git(f.main, "status", "--porcelain"), "", "shared checkout has no leftover tail");
});

test("an ignored dogfood tail is migrated and force-added", (t) => {
  const f = fixture({ ignoreAgents: true });
  t.after(() => fs.rmSync(f.dir, { recursive: true, force: true }));
  // A persona wrote the plan in the shared checkout; the landing checkout has
  // its own ignored copy. Both are invisible to plain `git status`.
  fs.mkdirSync(path.join(f.main, ".agents", "features", "F-110"), { recursive: true });
  fs.writeFileSync(path.join(f.main, ".agents", "features", "F-110", "plan.md"), "shared plan\n");
  fs.mkdirSync(path.join(f.wt, ".agents", "features", "F-110"), { recursive: true });
  fs.writeFileSync(path.join(f.wt, ".agents", "features", "F-110", "plan.md"), "landing plan\n");

  const moved = finalize.syncTail("F-110", { root: f.wt, worktrees: [f.main, f.wt] });
  assert.strictEqual(moved.length, 0, "the landing copy wins; the shared copy is left alone");
  assert.strictEqual(fs.readFileSync(path.join(f.wt, ".agents", "features", "F-110", "plan.md"), "utf8"), "landing plan\n");

  const forced = finalize.forceAddTail("F-110", { root: f.wt });
  assert.strictEqual(forced.ok, true, forced.error);
  assert.deepStrictEqual(forced.added, [".agents/features/F-110/plan.md"]);
  assert.match(git(f.wt, "diff", "--cached", "--name-only"), /^\.agents\/features\/F-110\/plan\.md$/m);
});

test("syncTail is idempotent, case-insensitive and never overwrites the landing copy", (t) => {
  const f = fixture();
  t.after(() => fs.rmSync(f.dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(f.main, ".agents", "qa-plans"), { recursive: true });
  fs.writeFileSync(path.join(f.main, ".agents", "qa-plans", "f-110.md"), "shared\n");
  fs.mkdirSync(path.join(f.wt, ".agents", "qa-plans"), { recursive: true });
  fs.writeFileSync(path.join(f.wt, ".agents", "qa-plans", "F-110.md"), "landing\n");

  const moved = finalize.syncTail("f-110", { root: f.wt, worktrees: [f.main, f.wt] });

  assert.strictEqual(moved.length, 0);
  assert.strictEqual(fs.readFileSync(path.join(f.wt, ".agents", "qa-plans", "F-110.md"), "utf8"), "landing\n");
  assert.strictEqual(fs.readFileSync(path.join(f.main, ".agents", "qa-plans", "f-110.md"), "utf8"), "shared\n");
});

test("a <feature>-<suffix> handoff is this feature's tail; a longer id is not", (t) => {
  const f = fixture();
  t.after(() => fs.rmSync(f.dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(f.main, ".agents", "handoffs"), { recursive: true });
  fs.writeFileSync(path.join(f.main, ".agents", "handoffs", "F-110-notes.md"), "# suffixed tail\n");
  fs.writeFileSync(path.join(f.main, ".agents", "handoffs", "F-1100.md"), "# another feature\n");

  const tail = finalize.tailFilesIn(f.main, "F-110");
  assert.ok(tail.includes(".agents/handoffs/F-110-notes.md"), "boundary suffix belongs to F-110");
  assert.ok(!tail.includes(".agents/handoffs/F-1100.md"), "F-1100 is a different feature");

  const moved = finalize.syncTail("F-110", { root: f.wt, worktrees: [f.main, f.wt] });
  assert.deepStrictEqual(moved, [path.join(f.wt, ".agents", "handoffs", "F-110-notes.md")]);
  assert.ok(fs.existsSync(path.join(f.wt, ".agents", "handoffs", "F-110-notes.md")));
  assert.ok(fs.existsSync(path.join(f.main, ".agents", "handoffs", "F-1100.md")), "another feature is untouched");
});

test("review reports belong to a feature by directory segment, not basename", () => {
  assert.strictEqual(finalize.belongsToFeature(".agents/reviews/F-110/report.md", "F-110"), true);
  assert.strictEqual(finalize.belongsToFeature(".agents/reviews/f-110/report.md", "f-110"), true);
  assert.strictEqual(finalize.belongsToFeature(".agents/reviews/F-1100/report.md", "F-110"), false);
  assert.strictEqual(finalize.belongsToFeature(".agents/reviews/other/report.md", "F-110"), false);
  assert.strictEqual(finalize.belongsToFeature(".agents/reviews/F-110-audit/report.md", "F-110"), true);
  assert.strictEqual(finalize.belongsToFeature(".agents/reviews/F-110/report.md", "F-1100"), false);
});
