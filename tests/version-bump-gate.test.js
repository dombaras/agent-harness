"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const SCRIPT = path.join(__dirname, "..", "templates", "scripts", "qa", "check-integrate.js");

function run(cmd, args, cwd) {
  const r = spawnSync(cmd, args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
  });
  if (r.status !== 0) {
    throw new Error(`${cmd} ${args.join(" ")} failed: ${r.stderr || r.stdout}`);
  }
  return String(r.stdout || "").trim();
}

function write(root, rel, text) {
  const abs = path.join(root, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, text);
}

/* A minimal harness-shaped repo with a local bare `origin`, the branch under
 * test, and the shipped gate copied into `scripts/qa/` exactly as `update`
 * deploys it. */
function fixture(t, pkgOverrides) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bump-gate-"));
  const remote = fs.mkdtempSync(path.join(os.tmpdir(), "bump-gate-origin-"));
  t.after(() => {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(remote, { recursive: true, force: true });
  });

  const git = (...args) => run("git", args, root);
  git("init", "-q", "-b", "main");
  git("config", "user.email", "qa@example.invalid");
  git("config", "user.name", "QA Fixture");
  fs.mkdirSync(path.join(root, "scripts", "qa"), { recursive: true });
  fs.copyFileSync(SCRIPT, path.join(root, "scripts", "qa", "check-integrate.js"));
  write(
    root,
    "package.json",
    JSON.stringify(
      { name: "opencode-agent-harness", version: "1.0.0", ...(pkgOverrides || {}) },
      null,
      2
    ) + "\n"
  );
  write(root, "bin/cli.js", "// base\n");
  write(root, "templates/AGENTS.md", "# base\n");
  git("add", "-A");
  git("commit", "-qm", "base");
  git("init", "--bare", "-q", remote);
  git("remote", "add", "origin", remote);
  git("push", "-q", "-u", "origin", "main");
  return { root, git };
}

function gate(root) {
  return spawnSync(process.execPath, [path.join(root, "scripts", "qa", "check-integrate.js")], {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
  });
}

function feature(git) {
  git("checkout", "-q", "-b", "feature");
}

test("fails a templates change without a version bump", (t) => {
  const { root, git } = fixture(t);
  feature(git);
  write(root, "templates/AGENTS.md", "# changed\n");
  git("add", "-A");
  git("commit", "-qm", "change templates");

  const result = gate(root);
  assert.strictEqual(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stdout, /not newer than origin\/main's 1\.0\.0/);
  assert.match(result.stdout, /bump the harness version before push/);
});

test("passes once package.json is bumped past the base", (t) => {
  const { root, git } = fixture(t);
  feature(git);
  write(root, "templates/AGENTS.md", "# changed\n");
  write(root, "package.json", JSON.stringify({ name: "opencode-agent-harness", version: "1.0.1" }, null, 2) + "\n");
  git("add", "-A");
  git("commit", "-qm", "change templates + bump");

  const result = gate(root);
  assert.strictEqual(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /RESULT: green/);
});

test("does not gate a non-harness project", (t) => {
  const { root, git } = fixture(t, { name: "some-app" });
  feature(git);
  write(root, "templates/AGENTS.md", "# changed\n");
  git("add", "-A");
  git("commit", "-qm", "change templates");

  const result = gate(root);
  assert.strictEqual(result.status, 0, result.stdout + result.stderr);
});

test("passes docs-only changes at the same version", (t) => {
  const { root, git } = fixture(t);
  feature(git);
  write(root, "docs/note.md", "# note\n");
  git("add", "-A");
  git("commit", "-qm", "docs only");

  const result = gate(root);
  assert.strictEqual(result.status, 0, result.stdout + result.stderr);
});

test("counts uncommitted and untracked harness files", (t) => {
  const { root, git } = fixture(t);
  feature(git);

  write(root, "templates/AGENTS.md", "# dirty\n");
  let result = gate(root);
  assert.strictEqual(result.status, 1, result.stdout + result.stderr);

  git("checkout", "--", "templates/AGENTS.md");
  write(root, "templates/new-script.js", "// untracked\n");
  result = gate(root);
  assert.strictEqual(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stdout, /templates\/new-script\.js/);
});
