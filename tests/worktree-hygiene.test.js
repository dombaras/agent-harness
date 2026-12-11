"use strict";
/*
 * worktree-hygiene + check-worktrees — the close-out enforcement.
 *
 * Regression this locks: a landed feature used to leave (a) the main checkout
 * behind origin/main and (b) the merged feature worktree on disk, and every
 * session ended with a prose remark instead of a failing gate. The fixture
 * builds a real bare origin + linked worktree, so the test exercises the same
 * `git worktree list` / `merge-base` / `rev-list` calls the scripts use.
 */
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const hygiene = require("../scripts/qa/worktree-hygiene.js");
const finalize = require("../scripts/finalize.js");

const ROOT = path.resolve(__dirname, "..");

function git(cwd, ...args) {
  const res = spawnSync("git", args, { cwd, encoding: "utf8" });
  assert.strictEqual(res.status, 0, `git ${args.join(" ")} failed: ${res.stderr}`);
  return String(res.stdout || "").trim();
}

function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "harness-worktree-"));
  const origin = path.join(dir, "origin.git");
  const repo = path.join(dir, "repo");
  const wt = path.join(dir, "wt");
  spawnSync("git", ["init", "--bare", origin], { encoding: "utf8" });
  fs.mkdirSync(repo);
  git(repo, "init", "-q");
  git(repo, "config", "user.email", "test@example.com");
  git(repo, "config", "user.name", "Test");
  git(repo, "checkout", "-q", "-b", "main");
  fs.writeFileSync(path.join(repo, "README.md"), "base\n");
  git(repo, "add", "README.md");
  git(repo, "commit", "-qm", "base");
  git(repo, "remote", "add", "origin", origin);
  git(repo, "push", "-qu", "origin", "main");
  return { dir, origin, repo, wt };
}

/* Simulate a landing started from the primary checkout: commit on main, push
 * HEAD to origin/main, rewind local main, then leave the primary checkout on
 * the feature branch (the real post-finalize shape). */
function landedFeature(f) {
  fs.writeFileSync(path.join(f.repo, "feature.txt"), "feature\n");
  git(f.repo, "add", "feature.txt");
  git(f.repo, "commit", "-qm", "feature");
  git(f.repo, "branch", "f-1");
  git(f.repo, "push", "-q", "origin", "HEAD:main");
  git(f.repo, "reset", "-q", "--hard", "HEAD~1");
  git(f.repo, "checkout", "-q", "f-1");
}

test("hygiene flags a merged, clean worktree and stale main as leftovers", () => {
  const f = fixture();
  // The worktree starts at main's HEAD, so it is already merged.
  git(f.repo, "worktree", "add", "-q", f.wt, "-b", "f-1");

  const h = hygiene.hygiene(f.repo, "main", f.repo);
  assert.ok(h, "hygiene returns a report for a git repo");
  assert.strictEqual(h.hasBase, true);
  assert.strictEqual(h.main.behind, 0);
  assert.strictEqual(h.linked.length, 1);
  assert.strictEqual(h.stale.length, 1, "a merged, clean worktree is a leftover");
  assert.strictEqual(h.stale[0].branch, "f-1");
  assert.strictEqual(h.mergedDirty.length, 0);
  assert.match(hygiene.describe(h), /merged worktree\(s\) left on disk/);
  assert.ok(
    hygiene.closeOutAdvice(h).some((a) => a.includes("worktree-prune")),
    "close-out advice names the prune command"
  );
});

test("hygiene flags a primary checkout left on a landed feature branch and restores it", () => {
  const f = fixture();
  landedFeature(f);

  const h = hygiene.hygiene(f.repo, "main", f.repo);
  assert.strictEqual(h.main.onBase, false);
  assert.strictEqual(h.main.landedBranch, "f-1");
  assert.match(hygiene.describe(h), /landed feature branch f-1/);
  assert.ok(
    hygiene.closeOutAdvice(h).some((a) => a.includes("switch main") && a.includes("branch -d f-1")),
    "close-out advice names the switch-back command"
  );

  const restored = finalize.restoreMainCheckout(h);
  assert.strictEqual(restored.ok, true, restored.reason);
  assert.strictEqual(git(f.repo, "branch", "--show-current"), "main");
  assert.strictEqual(git(f.repo, "rev-list", "--count", "HEAD..origin/main"), "0");
  assert.strictEqual(git(f.repo, "branch", "--list", "f-1"), "");

  const after = hygiene.hygiene(f.repo, "main", f.repo);
  assert.strictEqual(after.main.landedBranch, null);
  assert.strictEqual(after.main.behind, 0);
});

test("restoreMainCheckout refuses to switch a dirty landed checkout", () => {
  const f = fixture();
  landedFeature(f);
  fs.writeFileSync(path.join(f.repo, "dirty.txt"), "wip\n");

  const h = hygiene.hygiene(f.repo, "main", f.repo);
  assert.strictEqual(h.main.dirty, 1);
  const restored = finalize.restoreMainCheckout(h);
  assert.strictEqual(restored.ok, false);
  assert.match(restored.reason, /dirty/);
  assert.strictEqual(git(f.repo, "branch", "--show-current"), "f-1");
});

test("an unlanded feature branch in the primary checkout is not restored", () => {
  const f = fixture();
  fs.writeFileSync(path.join(f.repo, "feature.txt"), "unlanded\n");
  git(f.repo, "add", "feature.txt");
  git(f.repo, "commit", "-qm", "unlanded");
  git(f.repo, "checkout", "-q", "-b", "f-1");

  const h = hygiene.hygiene(f.repo, "main", f.repo);
  assert.strictEqual(h.main.landedBranch, null);
  const restored = finalize.restoreMainCheckout(h);
  assert.strictEqual(restored.changed, false);
  assert.strictEqual(git(f.repo, "branch", "--show-current"), "f-1");
});

test("check-worktrees exits non-zero on leftovers and zero once they are pruned", () => {
  const f = fixture();
  git(f.repo, "worktree", "add", "-q", f.wt, "-b", "f-1");

  const env = { ...process.env };
  delete env.CI;
  const failed = spawnSync(process.execPath, [path.join(ROOT, "scripts/qa/check-worktrees.js"), "--root", f.repo], {
    encoding: "utf8",
    env,
  });
  assert.strictEqual(failed.status, 1, failed.stdout + failed.stderr);
  assert.match(failed.stderr, /merged worktree left behind/);

  git(f.repo, "worktree", "remove", "--force", f.wt);
  const passed = spawnSync(process.execPath, [path.join(ROOT, "scripts/qa/check-worktrees.js"), "--root", f.repo], {
    encoding: "utf8",
    env,
  });
  assert.strictEqual(passed.status, 0, passed.stdout + passed.stderr);
  assert.match(passed.stdout, /check-worktrees: OK/);
});

test("check-worktrees fails when the primary checkout is on a landed feature branch", () => {
  const f = fixture();
  landedFeature(f);
  const env = { ...process.env };
  delete env.CI;
  const res = spawnSync(process.execPath, [path.join(ROOT, "scripts/qa/check-worktrees.js"), "--root", f.repo], {
    encoding: "utf8",
    env,
  });
  assert.strictEqual(res.status, 1, res.stdout + res.stderr);
  assert.match(res.stderr, /landed feature branch f-1/);
});

test("check-worktrees is a no-op on CI runners", () => {
  const f = fixture();
  git(f.repo, "worktree", "add", "-q", f.wt, "-b", "f-1");
  const res = spawnSync(process.execPath, [path.join(ROOT, "scripts/qa/check-worktrees.js"), "--root", f.repo], {
    encoding: "utf8",
    env: { ...process.env, CI: "true" },
  });
  assert.strictEqual(res.status, 0, res.stdout + res.stderr);
  assert.match(res.stdout, /skipped in CI/);
});
