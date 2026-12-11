#!/usr/bin/env node
"use strict";
/*
 * board-sync publish — a board-only push must not be blocked by the project's
 * pre-push code battery.
 *
 * The canonical checkout is a development tree: generated artifacts (`.next`,
 * `node_modules`) can make `test:quick` red for reasons that have nothing to do
 * with BACKLOG.md. Running the hook on a board-only push stranded rows as
 * unpublished local commits (the F-032..F-034 drift on LibraryOS), so
 * `publishBoard` skips the hook *only* when every commit in the pushed range is
 * board-only. A range that carries code keeps the full battery.
 */
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const boardSync = require("../scripts/qa/board-sync.js");

function run(cwd, args) {
  const r = spawnSync("git", ["-C", cwd, ...args], { encoding: "utf8" });
  assert.strictEqual(r.status, 0, `git ${args.join(" ")} failed:\n${r.stderr || r.stdout}`);
  return r.stdout.trim();
}

function commit(cwd, message) {
  run(cwd, ["add", "-A"]);
  run(cwd, ["commit", "-q", "-m", message]);
}

/* A clone whose pre-push hook always fails, exactly like a project gate that is
 * red on the development tree. The remote starts at the clone's first commit. */
function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "board-sync-publish-"));
  const remote = path.join(root, "origin.git");
  const work = path.join(root, "work");
  fs.mkdirSync(remote);
  run(remote, ["init", "--bare", "-q"]);
  run(root, ["init", "-q", "-b", "main", work]);
  run(work, ["config", "user.email", "test@example.com"]);
  run(work, ["config", "user.name", "board test"]);
  run(work, ["config", "commit.gpgsign", "false"]);
  fs.writeFileSync(path.join(work, "BACKLOG.md"), "# Board\n\n| id | task |\n| -- | ---- |\n");
  commit(work, "chore: seed board");
  run(work, ["remote", "add", "origin", remote]);
  run(work, ["push", "-q", "-u", "origin", "main"]);
  const hook = path.join(work, ".git", "hooks", "pre-push");
  fs.writeFileSync(hook, "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  return { root: work, remote };
}

function remoteSubjects(remote) {
  return run(remote, ["log", "--format=%s", "main"]).split("\n").filter(Boolean);
}

test("board-only publish skips a failing pre-push hook and lands the row", () => {
  const { root, remote } = fixture();
  fs.appendFileSync(path.join(root, "BACKLOG.md"), "\n| F-001 | a row |\n");
  commit(root, "chore(board): add F-001");

  const pub = boardSync.publishBoard(root, "origin/main", "chore(board): test");

  assert.strictEqual(pub.published, true, JSON.stringify(pub));
  assert.strictEqual(pub.reason, "pushed-board-only");
  assert.ok(remoteSubjects(remote).includes("chore(board): add F-001"), "the board commit reached the remote");
});

test("a range that carries code still runs (and is blocked by) the pre-push hook", () => {
  const { root, remote } = fixture();
  fs.writeFileSync(path.join(root, "app.js"), "module.exports = 1;\n");
  commit(root, "feat: change code");
  fs.appendFileSync(path.join(root, "BACKLOG.md"), "\n| F-002 | a row |\n");
  commit(root, "chore(board): add F-002");

  const pub = boardSync.publishBoard(root, "origin/main", "chore(board): test");

  assert.strictEqual(pub.published, false, JSON.stringify(pub));
  assert.strictEqual(pub.reason, "push-failed");
  assert.deepStrictEqual(remoteSubjects(remote), ["chore: seed board"], "the mixed range never reached the remote");
});
