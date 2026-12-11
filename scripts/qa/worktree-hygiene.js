#!/usr/bin/env node
"use strict";
/*
 * worktree-hygiene — one source of truth for "is this checkout closed out?".
 *
 * The failure this prevents: a session lands its feature worktree, then ends
 * with "main is N commits behind and dirty" and "worktree <id> is still in
 * place — prune it later". Both are invisible to every gate, so they
 * accumulate: merged worktrees pile up, the main checkout drifts, and the next
 * session works on top of unrelated uncommitted edits (which is exactly how
 * two sessions collide in CHANGELOG.md / package.json / AGENTS.md).
 *
 * Everything here is read-only and cheap: `git worktree list --porcelain` plus
 * one `git status` / `git rev-list` per worktree. Callers decide the policy:
 *
 *   - finalize/ship:  warn + converge the main checkout after a landing
 *   - check-worktrees: fail when a merged worktree is left behind or main is stale
 *   - orient:         show the summary at session start
 *
 * Usage:
 *   node scripts/qa/worktree-hygiene.js [--root <dir>] [--base main] [--json]
 */
const { spawnSync } = require("child_process");
const fs = require("fs");
const path = require("path");

function git(dir, args) {
  const res = spawnSync("git", ["-C", dir, ...args], { encoding: "utf8" });
  return {
    ok: res.status === 0,
    out: String(res.stdout || "").trim(),
    err: String(res.stderr || "").trim(),
  };
}

/* Parse `git worktree list --porcelain` into records. The first record is the
 * main checkout (the only one without `worktree` pointing under .worktrees). */
function listWorktrees(root) {
  const res = git(root, ["worktree", "list", "--porcelain"]);
  if (!res.ok) return [];
  const records = [];
  let current = null;
  for (const line of res.out.split(/\r?\n/)) {
    if (line.startsWith("worktree ")) {
      current = { path: line.slice("worktree ".length).trim(), head: null, branch: null, bare: false, detached: false, locked: false, prunable: false };
      records.push(current);
    } else if (!current) {
      continue;
    } else if (line.startsWith("HEAD ")) {
      current.head = line.slice("HEAD ".length).trim();
    } else if (line.startsWith("branch ")) {
      const ref = line.slice("branch ".length).trim();
      current.branch = ref.replace(/^refs\/heads\//, "");
    } else if (line === "detached") {
      current.detached = true;
    } else if (line === "bare") {
      current.bare = true;
    } else if (line.startsWith("locked")) {
      current.locked = true;
    } else if (line.startsWith("prunable")) {
      current.prunable = true;
    }
  }
  return records;
}

/* The managed worktree container for `mainPath`: `<repo>/../.worktrees/<repo>`
 * (the default `backlog worktree` location, line 29 of backlog.js). Orphan
 * directories live here after `git worktree remove` pruned the admin entry but
 * the checkout survived (or a hand-deleted admin dir). `git worktree list`
 * cannot see them, so every close-out gate was blind to the pile-up. */
function managedWorktreeRoot(mainPath) {
  const repo = path.basename(path.resolve(mainPath));
  return path.resolve(mainPath, "..", ".worktrees", repo);
}

/* Direct child directories of the managed root that `git worktree list` no
 * longer knows about. Read-only and cheap (one readdir); safety analysis is
 * deferred to `pruneOrphans` so every caller can name the leftovers first. */
function orphanWorktrees(records, mainPath) {
  const container = managedWorktreeRoot(mainPath);
  let entries = [];
  try {
    entries = fs.readdirSync(container, { withFileTypes: true });
  } catch {
    return [];
  }
  const known = new Set((records || []).map((r) => path.resolve(r.path)));
  return entries
    .filter((e) => e.isDirectory())
    .map((e) => path.resolve(container, e.name))
    .filter((dir) => !known.has(dir))
    .map((dir) => ({ path: dir, name: path.basename(dir) }));
}

/* Generated output a removed checkout can safely lose; never part of the
 * "content must be in the object database" proof. */
const BUILD_DIRS = new Set([
  ".git",
  "node_modules",
  ".next",
  "dist",
  "build",
  "out",
  "target",
  "coverage",
  ".turbo",
  ".cache",
  ".parcel-cache",
  "vendor",
]);

function dataFiles(dir, rel = "", out = []) {
  let entries = [];
  try {
    entries = fs.readdirSync(path.join(dir, rel), { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    if (BUILD_DIRS.has(e.name)) continue;
    const child = rel ? path.join(rel, e.name) : e.name;
    if (e.isDirectory()) dataFiles(dir, child, out);
    else out.push(child);
  }
  return out;
}

/* Prove a file's content already exists in `repo`'s object database. A symlink
 * is never provable (it may point outside the checkout). */
function fileInObjectDb(repo, file) {
  let stat;
  try {
    stat = fs.lstatSync(file);
  } catch {
    return false;
  }
  if (stat.isSymbolicLink()) return false;
  const hashed = spawnSync("git", ["-C", repo, "hash-object", "--", file], { encoding: "utf8" });
  const sha = String(hashed.stdout || "").trim();
  if (hashed.status !== 0 || !sha) return false;
  return spawnSync("git", ["-C", repo, "cat-file", "-e", sha], { encoding: "utf8" }).status === 0;
}

/* `{ ok, reason }` — every non-build file is content already committed to the
 * repo's object database, so deleting the checkout loses no source. */
function contentIsProvable(repo, dir) {
  for (const rel of dataFiles(dir)) {
    if (!fileInObjectDb(repo, path.join(dir, rel))) {
      return { ok: false, reason: `content not in the git object database: ${rel}` };
    }
  }
  return { ok: true };
}

/* Is the orphan checkout a live session's current root (a lease inside it) or
 * the target of a live session's `.worktree` pointer in the main tree? */
function ownedByLiveSession(mainPath, dir) {
  let leases;
  try {
    leases = require("./lease-lib.js");
  } catch {
    return true; // cannot tell => keep (fail safe)
  }
  try {
    if (leases.liveLeases(dir, { includeChildren: true }).length) return true;
    for (const rec of leases.liveLeases(mainPath, { includeChildren: true })) {
      const sid = rec.sessionID || (rec.name || "").replace(/\.json$/, "");
      if (!sid) continue;
      const pointer = leases.readWorktree(mainPath, sid);
      if (pointer && path.resolve(pointer) === path.resolve(dir)) return true;
    }
  } catch {
    return true; // unknown liveness => keep (fail safe)
  }
  return false;
}

/**
 * Converge unregistered worktree directories. A directory is removed only when
 * every non-build file is provably in the git object database AND no live
 * session owns it; everything else is kept with a reason. `dryRun` reports
 * without deleting.
 *
 * @returns {{container:string, removed:Array, kept:Array}}
 */
function pruneOrphans(records, mainPath, opts = {}) {
  const orphans = orphanWorktrees(records, mainPath);
  const removed = [];
  const kept = [];
  for (const orphan of orphans) {
    if (ownedByLiveSession(mainPath, orphan.path)) {
      kept.push({ ...orphan, reason: "in use by a live session" });
      continue;
    }
    const proof = contentIsProvable(mainPath, orphan.path);
    if (!proof.ok) {
      kept.push({ ...orphan, reason: proof.reason });
      continue;
    }
    if (!opts.dryRun) {
      try {
        fs.rmSync(orphan.path, { recursive: true, force: true });
      } catch (err) {
        kept.push({ ...orphan, reason: `could not remove: ${err.message}` });
        continue;
      }
    }
    removed.push(orphan);
  }
  return { container: managedWorktreeRoot(mainPath), removed, kept };
}

/* Dirty entries, excluding ignored files. */
function statusEntries(dir) {
  const res = git(dir, ["status", "--porcelain"]);
  if (!res.ok) return [];
  return res.out.split(/\r?\n/).filter((l) => l && !l.startsWith("!!"));
}

function revListCount(dir, range) {
  const res = git(dir, ["rev-list", "--count", range]);
  const n = Number(res.out);
  return Number.isFinite(n) ? n : 0;
}

/* Is `ref` contained in `baseRef`? Callers fetch beforehand when they want a
 * network-fresh answer; this function never touches the network. */
function isMerged(dir, ref, baseRef) {
  if (!ref || !baseRef) return false;
  return git(dir, ["merge-base", "--is-ancestor", ref, baseRef]).ok;
}

/**
 * Summarise the repo's worktree hygiene.
 *
 * @param {string} root  any path inside the repo (main or linked worktree)
 * @param {string} base  integration branch name (default "main")
 * @param {string} [cwd] the caller's checkout, marked `current: true`
 * @returns {object|null} null when `root` is not a git repo
 */
function hygiene(root, base = "main", cwd = process.cwd()) {
  const worktrees = listWorktrees(root);
  if (!worktrees.length) return null;
  const main = worktrees[0];
  const currentPath = (() => {
    const res = git(cwd, ["rev-parse", "--show-toplevel"]);
    return res.ok ? res.out : path.resolve(cwd);
  })();
  const baseRef = `origin/${base}`;
  const hasBase = git(root, ["rev-parse", "--verify", "--quiet", baseRef]).ok;
  const mainBranch = main.branch || base;
  const mainHead = main.head || git(main.path, ["rev-parse", "HEAD"]).out;

  // The primary checkout is allowed to sit on a feature branch after a landing
  // (finalize ran there). That branch is a label, not active work: if origin/base
  // already contains its HEAD, the checkout should be put back on base. Keep
  // this separate from `merged`, which is the linked-worktree leftover signal.
  const mainMerged = hasBase && isMerged(main.path, mainHead, baseRef);
  const mainRawBranch = main.branch || null;

  const records = worktrees.map((wt) => {
    const dirty = statusEntries(wt.path);
    const merged = wt.path === main.path ? false : hasBase && isMerged(wt.path, wt.head, baseRef);
    return {
      ...wt,
      current: path.resolve(wt.path) === path.resolve(currentPath),
      main: wt.path === main.path,
      dirty: dirty.length,
      dirtyEntries: dirty.slice(0, 20),
      merged,
    };
  });

  const linked = records.filter((r) => !r.main);
  const mainDirty = records[0].dirtyEntries;
  const mainAhead = hasBase ? revListCount(main.path, `${baseRef}..${mainHead}`) : 0;
  const mainBehind = hasBase ? revListCount(main.path, `${mainHead}..${baseRef}`) : 0;

  const stale = linked.filter((w) => w.merged && w.dirty === 0);
  const orphans = orphanWorktrees(worktrees, main.path);

  return {
    base,
    baseRef,
    hasBase,
    main: {
      path: main.path,
      branch: mainBranch,
      ref: mainRawBranch,
      onBase: mainRawBranch === base,
      merged: mainMerged,
      // Set only when the primary checkout sits on a feature branch whose HEAD
      // is already contained in origin/base — the exact post-landing leftover.
      landedBranch: mainRawBranch && mainRawBranch !== base && mainMerged ? mainRawBranch : null,
      head: mainHead,
      dirty: mainDirty.length,
      dirtyEntries: mainDirty,
      ahead: mainAhead,
      behind: mainBehind,
      current: records[0].current,
    },
    worktrees: records,
    linked,
    // A linked worktree that is fully merged and clean is pure leftovers.
    stale: linked.filter((w) => w.merged && w.dirty === 0),
    // A merged worktree with uncommitted work cannot be pruned and will
    // collide with whichever session edits the same files next.
    mergedDirty: linked.filter((w) => w.merged && w.dirty > 0),
    // Directories in the managed container `git worktree list` no longer knows
    // about; `pruneOrphans` removes only provably-safe, session-free ones.
    orphanRoot: managedWorktreeRoot(main.path),
    orphans,
  };
}

/* One-paragraph human summary, reused by finalize/ship/orient. */
function describe(h) {
  if (!h) return "worktree hygiene: not a git repository";
  const lines = [];
  if (h.main.landedBranch)
    lines.push(`main checkout is on landed feature branch ${h.main.landedBranch} (should be on ${h.base})`);
  else if (!h.hasBase) lines.push(`(no ${h.baseRef} yet — merge/behind counts skipped)`);
  else if (h.main.behind > 0) lines.push(`main checkout is ${h.main.behind} commit(s) BEHIND ${h.baseRef}`);
  else if (h.main.ahead > 0) lines.push(`main checkout is ${h.main.ahead} commit(s) AHEAD of ${h.baseRef} (unpushed)`);
  else lines.push(`main checkout is in sync with ${h.baseRef}`);
  if (h.main.dirty) lines.push(`main checkout has ${h.main.dirty} uncommitted entr${h.main.dirty === 1 ? "y" : "ies"}`);
  if (h.stale.length) lines.push(`${h.stale.length} merged worktree(s) left on disk: ${h.stale.map((w) => w.branch || w.path).join(", ")}`);
  if (h.mergedDirty.length)
    lines.push(`${h.mergedDirty.length} merged worktree(s) still dirty (cannot prune): ${h.mergedDirty.map((w) => w.branch || w.path).join(", ")}`);
  if (h.orphans.length)
    lines.push(
      `${h.orphans.length} unregistered worktree dir(s) under ${h.orphanRoot}: ${h.orphans.map((o) => o.name).join(", ")}`
    );
  return lines.join("; ");
}

/* Close-out advice for a session that just landed a feature. */
function closeOutAdvice(h) {
  const advice = [];
  if (!h) return advice;
  if (h.main.landedBranch) {
    const dirty = h.main.dirty
      ? ` — its ${h.main.dirty} uncommitted entr${h.main.dirty === 1 ? "y" : "ies"} must be committed/stashed first`
      : "";
    advice.push(
      `main checkout is on landed feature branch ${h.main.landedBranch}${dirty}; switch it back: ` +
        `git -C ${h.main.path} switch ${h.base} && git -C ${h.main.path} merge --ff-only ${h.baseRef} && ` +
        `git -C ${h.main.path} branch -d ${h.main.landedBranch}`
    );
  } else if (h.main.behind > 0) {
    advice.push(
      h.main.dirty
        ? `main checkout is ${h.main.behind} behind and has uncommitted work — commit/stash it, then: git -C ${h.main.path} merge --ff-only ${h.baseRef}`
        : `converge the main checkout: git -C ${h.main.path} merge --ff-only ${h.baseRef}`
    );
  }
  if (h.stale.length) {
    advice.push(`remove merged worktrees: node scripts/backlog.js worktree-prune`);
  }
  if (h.mergedDirty.length) {
    advice.push(
      `merged worktree(s) still dirty — commit or discard before pruning: ${h.mergedDirty
        .map((w) => `${w.path} (${w.dirty} entries)`)
        .join(", ")}`
    );
  }
  if (h.orphans.length) {
    advice.push(
      `remove unregistered worktree dir(s) under ${h.orphanRoot} (only when their content is already in git and no session owns them): ` +
        `node scripts/backlog.js worktree-prune --remove-orphans`
    );
  }
  return advice;
}

function main() {
  const argv = process.argv.slice(2);
  const args = { base: "main", json: false, root: process.cwd(), removeOrphans: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--root") args.root = path.resolve(argv[++i]);
    else if (a === "--base") args.base = argv[++i];
    else if (a === "--json") args.json = true;
    else if (a === "--remove-orphans") args.removeOrphans = true;
    else if (a === "--help" || a === "-h") {
      console.log("worktree-hygiene — report main-checkout drift, leftover merged worktrees and unregistered dirs\n\n  node scripts/qa/worktree-hygiene.js [--root <dir>] [--base main] [--json] [--remove-orphans]");
      return;
    }
  }
  let h = hygiene(args.root, args.base);
  let prunedOrphans = null;
  if (h && args.removeOrphans) {
    prunedOrphans = pruneOrphans(h.worktrees, h.main.path);
    h = hygiene(args.root, args.base);
    if (prunedOrphans && !args.json) {
      for (const o of prunedOrphans.removed) console.log(`removed orphan worktree dir ${o.path}`);
      for (const o of prunedOrphans.kept) console.log(`kept orphan worktree dir ${o.path} (${o.reason})`);
      if (!prunedOrphans.removed.length && !prunedOrphans.kept.length) console.log("no orphan worktree dirs");
    }
  }
  if (args.json) {
    console.log(JSON.stringify(prunedOrphans ? { ...h, prunedOrphans } : h, null, 2));
    return;
  }
  console.log(`worktree hygiene (${h ? h.base : "n/a"})\n  ${describe(h)}`);
  for (const w of h ? h.linked : []) {
    const flags = [w.merged ? "merged" : "unmerged", w.dirty ? `${w.dirty} dirty` : "clean", w.current ? "current" : null].filter(Boolean);
    console.log(`  - ${w.branch || "(detached)"}  ${w.path}  [${flags.join(", ")}]`);
  }
  const advice = closeOutAdvice(h);
  if (advice.length) console.log("\nClose-out:\n" + advice.map((a) => `  - ${a}`).join("\n"));
}

if (require.main === module) main();

module.exports = {
  listWorktrees,
  statusEntries,
  isMerged,
  hygiene,
  describe,
  closeOutAdvice,
  managedWorktreeRoot,
  orphanWorktrees,
  pruneOrphans,
  contentIsProvable,
};
