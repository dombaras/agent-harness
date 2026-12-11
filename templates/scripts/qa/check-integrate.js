#!/usr/bin/env node
"use strict";
/*
 * test:integrate — pre-push rebase check (harness-shipped).
 *
 * Integrate-early gate: fails when the current branch is behind its upstream
 * (`origin/main`), so board/code conflicts surface before push instead of at the
 * merge. Runs a best-effort `git fetch`, then compares HEAD to the upstream
 * tracking branch. On "behind", it fails with the exact rebase + re-gate
 * sequence; on a dirty tree it warns that rebasing needs a clean tree.
 *
 * In the harness's own repo it also enforces the version bump: a branch that
 * changes `bin/` or `templates/` must carry a `package.json` version newer than
 * the integration target's. This is the landing-path twin of the unit guard in
 * `tests/agent-harness.test.js`, which cannot see a change once it is on `main`
 * (`origin/main..HEAD` is empty there).
 *
 * Exit 0 unless the branch is provably behind its upstream or a harness change
 * missed its version bump. Skipped outside a git repo / with no upstream
 * configured.
 */
const fs = require("fs");
const path = require("path");
const { execFileSync, spawnSync } = require("child_process");

const root = path.resolve(__dirname, "..", "..");

function git(args) {
  try {
    return execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  } catch (_) {
    return null;
  }
}

function insideGitRepo() {
  const r = git(["rev-parse", "--is-inside-work-tree"]);
  return !!r && r.trim() === "true";
}

function dirtyFiles() {
  const out = git(["status", "--porcelain"]) || "";
  return out.split(/\r?\n/).filter(Boolean);
}

function readPackageJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (_) {
    return null;
  }
}

function packageJsonAt(ref) {
  const raw = git(["show", `${ref}:package.json`]);
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch (_) {
    return null;
  }
}

// Numeric semver compare (major.minor.patch), matching bin/agent-harness.js.
function compareVersions(a, b) {
  const pa = String(a || "0").split(".").map((n) => parseInt(n, 10) || 0);
  const pb = String(b || "0").split(".").map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0) ? 1 : -1;
  }
  return 0;
}

const HARNESS_PREFIXES = ["bin/", "templates/"];

function isHarnessPath(file) {
  return HARNESS_PREFIXES.some((prefix) => file.startsWith(prefix));
}

/* Harness-owned files changed on this branch: committed since the upstream,
 * plus working-tree edits and untracked files (a new templates/ script is a
 * harness change before `git add`). */
function changedHarnessPaths(upstream) {
  const paths = (args) =>
    (git(args) || "")
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
  const all = [
    ...paths(["diff", "--name-only", `${upstream}..HEAD`]),
    ...paths(["diff", "HEAD", "--name-only"]),
    ...paths(["ls-files", "--others", "--exclude-standard"]),
  ];
  return [...new Set(all)].filter(isHarnessPath);
}

/* The harness's own package only: target projects must not be forced to bump
 * their app version because a shipped script changed. Returns null when the
 * bump is fine (or not applicable). */
function versionBumpFailure(upstream) {
  const pkg = readPackageJson(path.join(root, "package.json"));
  if (!pkg || pkg.name !== "opencode-agent-harness") return null;
  const changed = changedHarnessPaths(upstream);
  if (!changed.length) return null;
  const base = packageJsonAt(upstream);
  const baseVersion = base && base.version;
  if (baseVersion && pkg.version && compareVersions(pkg.version, baseVersion) > 0) return null;
  return { version: pkg.version || "(missing)", baseVersion: baseVersion || "(unknown)", changed };
}

console.log("integrate gate \u2014 rebase onto main before pushing, so conflicts surface early");

if (!insideGitRepo()) {
  console.log("  \u26a0 not a git repo \u2014 integrate gate skipped");
  console.log("\nRESULT: skipped (0 failures)");
  process.exit(0);
}

// Best-effort fetch (never blocks the gate on network/auth failure).
try {
  git(["fetch", "--quiet", "origin"]);
} catch (_) {
  /* offline — rely on the local remote refs */
}

/* The integration TARGET is the canonical branch (`origin/main`), NOT the
 * branch's own upstream (`@{u}` = `origin/<feature>`). Comparing HEAD to the
 * branch's own remote falsely fails every legitimate post-rebase force-push:
 * after `git rebase origin/main`, HEAD is ahead of the stale `origin/<feature>`
 * and the gate demanded a rebase that had just been done, blocking the push.
 * Fall back to `@{u}` only when the canonical branch cannot be determined. */
function integrationTarget() {
  const sym = git(["symbolic-ref", "--short", "refs/remotes/origin/HEAD"]);
  if (sym) return sym.trim();
  for (const name of ["origin/main", "origin/master"]) {
    if (git(["rev-parse", "--verify", "--quiet", name])) return name;
  }
  return (git(["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"]) || "").trim();
}

const upstream = integrationTarget();
if (!upstream) {
  console.log("  \u26a0 no canonical branch / upstream configured \u2014 integrate gate skipped");
  console.log("\nRESULT: skipped (0 failures)");
  process.exit(0);
}

const counts = (git(["rev-list", "--left-right", "--count", `HEAD...${upstream}`]) || "").trim();
const parts = counts.split(/\s+/);
// `--left-right --count A...B` prints `<A-only>\t<B-only>`; here A=HEAD, B=upstream,
// so A-only = ahead, B-only = behind.
const ahead = parts.length === 2 ? parseInt(parts[0], 10) || 0 : 0;
const behind = parts.length === 2 ? parseInt(parts[1], 10) || 0 : 0;

const dirty = dirtyFiles().length;

if (behind > 0) {
  console.log(`  \u2717 behind ${upstream} by ${behind} commit(s) (ahead ${ahead})`);
  console.log(
    `    rebase first:  git rebase ${upstream}   then re-run: npm run test:backlog && npm run test:concurrency`
  );
  if (dirty) console.log("    \u26a0 working tree is dirty \u2014 commit or stash before rebasing");
  console.log(`\nRESULT: 1 FAILURE \u2014 rebase ${upstream} before push`);
  process.exit(1);
}

const bump = versionBumpFailure(upstream);
if (bump) {
  const shown = bump.changed.slice(0, 5).join(", ");
  const more = bump.changed.length > 5 ? ` (+${bump.changed.length - 5} more)` : "";
  console.log(
    `  \u2717 harness files changed (${shown}${more}) but package.json is ${bump.version}, ` +
      `not newer than ${upstream}'s ${bump.baseVersion}`
  );
  console.log(
    "    bump package.json and move the CHANGELOG Unreleased entries into the new version section, then commit"
  );
  console.log("\nRESULT: 1 FAILURE \u2014 bump the harness version before push");
  process.exit(1);
}

console.log(`  \u2713 up to date with ${upstream} (ahead ${ahead})`);
if (dirty) console.log(`  \u26a0 working tree is dirty (${dirty} change(s)) \u2014 commit before push`);
console.log("\nRESULT: green");
process.exit(0);
