#!/usr/bin/env node
"use strict";
/*
 * Session-lease primitives (harness-shipped). One home for the `.serve/sessions/`
 * lease format + liveness rules, shared by the context-guard plugin (writer) and
 * `check-concurrency.js` (reader) so the two can never disagree on what "live"
 * means.
 *
 * A lease is `.serve/sessions/<sessionID>.json`:
 *   { sessionID, pid, bootId, procStart, startedAt, heartbeatAt }
 *
 * Liveness is deliberately conservative — a false "live" blocks an innocent
 * push, so every signal must agree:
 *   - the pid must exist (EPERM counts as alive: it exists, just not ours);
 *   - the process BIRTH TOKEN must match. `bootId` + `/proc/<pid>/stat`
 *     starttime identify one specific process incarnation, so a recycled pid
 *     (the OS handing the number to a new opencode) is not mistaken for the
 *     session that wrote the lease — the 0.1.67 false-positive this fixes;
 *   - the lease must carry a fresh heartbeat. The plugin touches it on every
 *     event/tool call, so a session that ended without a `session.deleted`
 *     event (TUI closed, server still alive) goes stale instead of lingering
 *     forever.
 *
 * The birth token is Linux/WSL-only (`/proc`); elsewhere `bootId`/`procStart`
 * are null and liveness falls back to pid + heartbeat.
 */
const fs = require("fs");
const path = require("path");

/* Heartbeat freshness window. A session that ended without a
 * `session.deleted` event (TUI closed, server still alive) stops heartbeating,
 * so this window is the sole convergence bound for an abandoned lease. It is
 * deliberately long enough that a genuinely active session — which heartbeats
 * on every event/tool call — is never mistaken for stale, and short enough that
 * an abandoned lease does not block the concurrency gate / branch-switch guard
 * for most of a day. */
const DEFAULT_MAX_AGE_MS = 4 * 60 * 60 * 1000; // 4h heartbeat freshness window

let cachedBootId;
function bootId() {
  if (cachedBootId !== undefined) return cachedBootId;
  try {
    cachedBootId = fs.readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim() || null;
  } catch {
    cachedBootId = null;
  }
  return cachedBootId;
}

function processAlive(pid) {
  if (typeof pid !== "number" || !Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return !!(err && err.code === "EPERM"); // exists, owned by another user
  }
}

/* Field 22 (`starttime`, clock ticks since boot) of /proc/<pid>/stat. Parsing
 * past the final `)` avoids comm containing spaces/parens. */
function processStart(pid) {
  try {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, "utf8");
    const close = stat.lastIndexOf(")");
    if (close === -1) return null;
    const fields = stat.slice(close + 2).split(" ");
    const starttime = fields[19]; // field 3 begins here, so field 22 is index 19
    return starttime || null;
  } catch {
    return null;
  }
}

function birthToken(pid) {
  return { bootId: bootId(), procStart: processStart(pid) };
}

function leaseDir(root) {
  return path.join(root, ".serve", "sessions");
}

/* A session that creates its worktree mid-session keeps opencode's
 * `context.worktree` pinned to the MAIN tree, so the session's tree is recorded
 * separately as `.serve/sessions/<sessionID>.worktree` (written by
 * `scripts/backlog.js worktree`, cleared by `archive`/lease cleanup). The guard
 * plugin reads it to reroot bash calls into the worktree. One home for the path
 * shape, shared by backlog.js and the plugin. */
function worktreeFile(root, sessionID) {
  return path.join(leaseDir(root), `${sessionID}.worktree`);
}

function readWorktree(root, sessionID) {
  if (!sessionID) return null;
  try {
    return fs.readFileSync(worktreeFile(root, sessionID), "utf8").trim() || null;
  } catch {
    return null;
  }
}

function writeWorktree(root, sessionID, dir) {
  if (!sessionID) return false;
  const file = worktreeFile(root, sessionID);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, String(dir), "utf8");
  return true;
}

function clearWorktree(root, sessionID, onlyDir) {
  if (!sessionID) return;
  if (onlyDir && readWorktree(root, sessionID) !== path.resolve(onlyDir)) return;
  try {
    fs.rmSync(worktreeFile(root, sessionID), { force: true });
  } catch {
    /* best-effort */
  }
}

function readLeases(root) {
  const dir = leaseDir(root);
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const name of fs.readdirSync(dir)) {
    if (!name.endsWith(".json") || name.endsWith(".state.json") || name.endsWith(".persona.json")) continue;
    const file = path.join(dir, name);
    let rec;
    try {
      rec = JSON.parse(fs.readFileSync(file, "utf8"));
    } catch {
      rec = { sessionID: name.replace(/\.json$/, "") };
    }
    out.push({ file, name, ...rec });
  }
  return out;
}

function heartbeatAt(rec) {
  if (typeof rec.heartbeatAt === "number") return rec.heartbeatAt;
  if (typeof rec.startedAt === "number") return rec.startedAt;
  return 0;
}

/* { live, reason } where reason is one of: live | no-pid | dead | recycled |
 * stale. `now`/`maxAgeMs` are injectable for deterministic tests. */
function leaseStatus(rec, opts = {}) {
  const now = opts.now || Date.now();
  const maxAgeMs = opts.maxAgeMs || DEFAULT_MAX_AGE_MS;
  if (typeof rec.pid !== "number") return { live: false, reason: "no-pid" };
  if (!processAlive(rec.pid)) return { live: false, reason: "dead" };
  if (rec.bootId) {
    const cur = birthToken(rec.pid);
    if (cur.bootId && cur.bootId !== rec.bootId) return { live: false, reason: "recycled" };
    // The pid exists under our boot but is a different incarnation than the one
    // that wrote the lease.
    if (cur.procStart && rec.procStart && cur.procStart !== rec.procStart) {
      return { live: false, reason: "recycled" };
    }
  }
  const hb = heartbeatAt(rec);
  if (!hb || now - hb >= maxAgeMs) return { live: false, reason: "stale" };
  return { live: true, reason: "live" };
}

function isChildLease(rec) {
  return Boolean(rec && (rec.role === "child" || rec.parentSessionId));
}

function sameSessionFamily(a, b) {
  if (!a || !b) return false;
  const sidA = a.sessionID || null;
  const sidB = b.sessionID || null;
  const parA = a.parentSessionId || null;
  const parB = b.parentSessionId || null;
  if (sidA && sidB && sidA === sidB) return true;
  if (parA && sidB && parA === sidB) return true;
  if (parB && sidA && parB === sidA) return true;
  if (parA && parB && parA === parB) return true;
  return false;
}

function liveLeases(root, opts = {}) {
  return readLeases(root).filter((rec) => {
    if (!opts.includeChildren && isChildLease(rec)) return false;
    return leaseStatus(rec, opts).live;
  });
}

function otherLiveLeases(root, sessionID, opts = {}) {
  const self = { sessionID: sessionID || null, parentSessionId: opts.parentSessionId || null };
  return liveLeases(root, opts).filter((rec) => !sameSessionFamily(rec, self));
}

/* Same checkout, tolerating a trailing separator and the Windows
 * case-insensitive filesystem rule. */
function sameDir(a, b) {
  const x = path.resolve(String(a || ""));
  const y = path.resolve(String(b || ""));
  return process.platform === "win32" ? x.toLowerCase() === y.toLowerCase() : x === y;
}

/* Where a lease's session lives NOW, per the caller's resolver (release builds
 * inject `store-lib.sessionDirectory`). "" means "unknown", which callers must
 * treat as "keep the old behavior" — never as proof that the lease moved. */
function leaseSessionDir(rec, opts) {
  if (typeof opts.resolveDir !== "function") return "";
  const sid = rec.sessionID || (rec.name && rec.name.replace(/\.json$/, "")) || "";
  if (!sid) return "";
  try {
    return opts.resolveDir(sid) || "";
  } catch (_) {
    return "";
  }
}

/* Live leases whose session still lives in `root`. A session moved by
 * `session_move` leaves a GHOST lease in the tree it left (the plugin instance
 * there keeps heartbeating its stale root), and a ghost must never count as
 * "this checkout is in use" or "the caller is rooted here" — the F-021 prune
 * block. An unresolvable directory keeps the lease (conservative fallback). */
function liveLeasesIn(root, opts = {}) {
  return liveLeases(root, opts).filter((rec) => {
    const dir = leaseSessionDir(rec, opts);
    return !dir || sameDir(dir, root);
  });
}

/* Retire the GHOST leases in `root` — live leases whose session the resolver
 * places in a different checkout. Never touches a lease whose directory is
 * unknown or still this tree. Returns [{sessionID, directory}]. */
function retireForeignLeases(root, opts = {}) {
  if (typeof opts.resolveDir !== "function") return [];
  const removed = [];
  for (const rec of readLeases(root)) {
    if (!leaseStatus(rec, opts).live) continue;
    const dir = leaseSessionDir(rec, opts);
    if (!dir || sameDir(dir, root)) continue;
    try {
      fs.rmSync(rec.file, { force: true });
      if (rec.name) {
        fs.rmSync(path.join(leaseDir(root), rec.name.replace(/\.json$/, ".worktree")), { force: true });
      }
      removed.push({ sessionID: rec.sessionID || rec.name, directory: dir });
    } catch (_) {
      /* best-effort */
    }
  }
  return removed;
}

/* Write/replace a lease for a primary session. An external hook process (such
 * as `agy-guard.js`) may pass `meta.pid` for its live ancestor CLI PID so
 * `birthToken(pid)` matches the long-lived CLI process rather than the
 * ephemeral hook child. */
function writeLease(root, sessionID, meta = {}) {
  const dir = leaseDir(root);
  fs.mkdirSync(dir, { recursive: true });
  const now = Date.now();
  const pid = Number.isInteger(meta.pid) && meta.pid > 0 ? meta.pid : process.pid;
  const tok = birthToken(pid);
  const rec = {
    sessionID,
    startedAt: now,
    heartbeatAt: now,
    ...meta,
    pid,
    bootId: tok.bootId,
    procStart: tok.procStart,
  };
  fs.writeFileSync(path.join(dir, `${sessionID}.json`), JSON.stringify(rec));
  return rec;
}

/* Refresh the heartbeat so an active-but-quiet session stays live. If the lease
 * is missing (never created, pruned as stale, or lost) it is RE-CREATED: a
 * session that comes back after the freshness window must re-arm its lease on
 * its first activity, not run unleased. Forward `meta` on re-creation so an
 * explicit ancestor `pid` (e.g. `agy-guard.js`) is preserved. */
function touchLease(root, sessionID, meta = {}) {
  const file = path.join(leaseDir(root), `${sessionID}.json`);
  try {
    const rec = JSON.parse(fs.readFileSync(file, "utf8"));
    rec.heartbeatAt = Date.now();
    fs.writeFileSync(file, JSON.stringify(rec));
  } catch {
    try {
      writeLease(root, sessionID, meta);
    } catch {
      /* best-effort */
    }
  }
}

function clearLease(root, sessionID) {
  // Also drop the session's mid-session worktree pointer (`.worktree`) and
  // state sidecar (`.state.json`), so a closed session can't leave the tools
  // rooted in a worktree it no longer owns or retain stale state.
  try {
    fs.rmSync(path.join(leaseDir(root), `${sessionID}.json`), { force: true });
    fs.rmSync(worktreeFile(root, sessionID), { force: true });
    fs.rmSync(path.join(leaseDir(root), `${sessionID}.state.json`), { force: true });
  } catch {
    /* best-effort */
  }
}

/* Remove every lease that is not live, plus orphaned child leases whose parent
 * is no longer live in `root`. Returns [{sessionID, reason, pid}]. */
function pruneLeases(root, opts = {}) {
  const removed = [];
  const all = readLeases(root);
  const liveParents = new Set(
    all
      .filter((rec) => !isChildLease(rec) && leaseStatus(rec, opts).live)
      .map((rec) => rec.sessionID || (rec.name && rec.name.replace(/\.json$/, "")))
      .filter(Boolean)
  );
  for (const rec of all) {
    const status = leaseStatus(rec, opts);
    const orphanedChild =
      status.live &&
      isChildLease(rec) &&
      rec.parentSessionId &&
      !liveParents.has(rec.parentSessionId);
    if (status.live && !orphanedChild) continue;
    const reason = orphanedChild ? "orphaned-child" : status.reason;
    try {
      fs.rmSync(rec.file, { force: true });
      if (rec.name) {
        fs.rmSync(path.join(leaseDir(root), rec.name.replace(/\.json$/, ".worktree")), { force: true });
        fs.rmSync(path.join(leaseDir(root), rec.name.replace(/\.json$/, ".persona.json")), { force: true });
        fs.rmSync(path.join(leaseDir(root), rec.name.replace(/\.json$/, ".state.json")), { force: true });
      }
      removed.push({ sessionID: rec.sessionID || rec.name, reason, pid: rec.pid });
    } catch {
      /* best-effort */
    }
  }
  return removed;
}

function describeLease(rec, opts = {}) {
  const status = leaseStatus(rec, opts);
  const age = typeof rec.startedAt === "number" ? Math.round((Date.now() - rec.startedAt) / 60000) : null;
  return `${rec.sessionID || rec.name} (pid ${rec.pid}, age ${age == null ? "?" : age + "m"}, ${status.reason})`;
}

module.exports = {
  DEFAULT_MAX_AGE_MS,
  bootId,
  processAlive,
  processStart,
  birthToken,
  leaseDir,
  worktreeFile,
  readWorktree,
  writeWorktree,
  clearWorktree,
  readLeases,
  heartbeatAt,
  leaseStatus,
  isChildLease,
  sameSessionFamily,
  liveLeases,
  otherLiveLeases,
  sameDir,
  leaseSessionDir,
  liveLeasesIn,
  retireForeignLeases,
  writeLease,
  touchLease,
  clearLease,
  pruneLeases,
  describeLease,
};
