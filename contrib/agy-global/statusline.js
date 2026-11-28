#!/usr/bin/env node
"use strict";
/*
 * agy-statusline — persistent Antigravity CLI (`agy`) footer badge mirroring
 * OpenCode's `harness-version` TUI badge (`templates/.opencode/plugins/harness-version/version.mjs`).
 *
 * Configured in `~/.gemini/antigravity-cli/settings.json` with
 * `stack_with_default: true` by `agent-harness install-global`, so `agy` keeps
 * its native status bar and stacks this compact harness badge beneath it:
 *
 *   harness v0.7.1
 *   harness v0.7.0 → v0.7.1 ↻restart
 *   harness v0.7.0 ↑0.7.1
 *   harness v0.7.0 ⚠update blocked
 *
 * Prints nothing in non-harness directories (no `.harness.json`).
 */
const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");

function cmpVer(a, b) {
  const pa = String(a || "0").split(".").map((n) => parseInt(n, 10) || 0);
  const pb = String(b || "0").split(".").map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d;
  }
  return 0;
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

function mtimeMs(file) {
  try {
    return fs.statSync(file).mtimeMs;
  } catch {
    return null;
  }
}

function findHarnessRoot(startDir) {
  if (typeof startDir !== "string" || !startDir.trim()) return null;
  let dir = path.resolve(startDir);
  for (let i = 0; i < 64; i++) {
    if (fs.existsSync(path.join(dir, ".harness.json"))) return dir;
    if (fs.existsSync(path.join(dir, ".git"))) return null;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

function procIdentity(pid) {
  try {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, "utf8");
    const close = stat.lastIndexOf(")");
    if (close === -1) return null;
    const start = stat.slice(close + 2).trim().split(" ")[19];
    const boot = fs.readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim();
    return start && boot ? { boot, start } : null;
  } catch {
    return null;
  }
}

function writerAlive(pid, boot, start) {
  if (pid === undefined || pid === null) return true;
  const n = Number(pid);
  if (!Number.isInteger(n) || n <= 0) return false;
  if (n === process.pid) return true;
  if (typeof boot === "string" && boot && typeof start === "string" && start) {
    const now = procIdentity(n);
    if (now && (now.boot !== boot || now.start !== start)) return false;
  }
  try {
    process.kill(n, 0);
    return true;
  } catch (err) {
    return Boolean(err && err.code === "EPERM");
  }
}

function readHarnessVersion(dir) {
  const v = readJson(path.join(dir, ".harness.json"))?.version;
  return typeof v === "string" && v.trim() ? v.trim() : null;
}

function readHarnessUpdate(dir) {
  const doc = readJson(path.join(dir, ".serve", "harness-update.json"));
  const deployed = readHarnessVersion(dir);
  const latest = typeof doc?.latest === "string" && doc.latest.trim() ? doc.latest.trim() : null;
  if (!deployed || !latest || cmpVer(deployed, latest) >= 0) return null;
  return { deployed, latest };
}

function readFreshness(dir, status) {
  const doc = readJson(path.join(dir, ".serve", "harness-freshness.json"));
  if (!doc) return null;
  const legacy = status === "restart-needed" && doc.status === "refreshed";
  if (doc.status !== status && !legacy) return null;
  const deployed = readHarnessVersion(dir);
  const latest = typeof doc.latest === "string" && doc.latest.trim() ? doc.latest.trim() : null;
  let have = typeof doc.have === "string" && doc.have.trim() ? doc.have.trim() : null;
  let active = typeof doc.active === "string" && doc.active.trim() ? doc.active.trim() : null;
  if (legacy) {
    if (!deployed || !latest || deployed !== latest) return null;
    active = have;
    have = deployed;
  }
  if (deployed && deployed !== have) return null;
  const wrote = Number(doc.wrote);
  const current = mtimeMs(path.join(dir, ".harness.json"));
  if (Number.isFinite(wrote) && current !== null && current > wrote + 1000) return null;
  if (status === "restart-needed" && !writerAlive(doc.pid, doc.pidBoot, doc.pidStart)) return null;
  const verdict = { have, latest };
  if (active) verdict.active = active;
  if (status === "blocked") {
    verdict.reason =
      typeof doc.reason === "string" && doc.reason.trim() ? doc.reason.trim() : "update blocked";
  }
  return verdict;
}

function formatHarnessBadge({ current, update, restart, blocked } = {}) {
  if (!current) return null;
  const active = restart ? restart.active || current : current;
  const inactive = Boolean(restart) && active !== current;
  const parts = [`harness v${inactive ? active : current}`];
  if (inactive) parts.push(`→ v${current}`);
  if (update?.latest) parts.push(`↑${update.latest}`);
  if (restart) parts.push("↻restart");
  if (blocked) {
    parts.push(
      blocked.reason === "update failed"
        ? "⚠update failed"
        : blocked.reason === "update available"
          ? "⚠update pending"
          : "⚠update blocked"
    );
  }
  return parts.join(" ");
}

function renderStatusLine(payload, opts = {}) {
  const p = payload && typeof payload === "object" ? payload : {};
  const startDir =
    (p.workspace && (p.workspace.project_dir || p.workspace.current_dir)) ||
    p.cwd ||
    opts.cwd ||
    process.cwd();
  const root = findHarnessRoot(startDir);
  if (!root) return "";
  const current = readHarnessVersion(root);
  if (!current) return "";
  const update = readHarnessUpdate(root);
  const restart = readFreshness(root, "restart-needed");
  const blocked = readFreshness(root, "blocked");
  const badge = formatHarnessBadge({ current, update, restart, blocked });
  if (!badge) return "";
  const noColor = opts.noColor !== undefined ? Boolean(opts.noColor) : Boolean(process.env.NO_COLOR);
  if (noColor) return badge;
  const color = blocked ? "\x1b[33m" : restart || update ? "\x1b[36m" : "\x1b[2m";
  return `${color}${badge}\x1b[0m`;
}

function parseArgs(argv) {
  const args = Array.isArray(argv) ? argv : [];
  let wrap = null;
  let noColor;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--wrap" && i + 1 < args.length) {
      wrap = args[++i];
    } else if (typeof arg === "string" && arg.startsWith("--wrap=")) {
      wrap = arg.slice("--wrap=".length);
    } else if (arg === "--no-color") {
      noColor = true;
    }
  }
  if (!wrap && process.env.HARNESS_STATUSLINE_WRAP) {
    wrap = process.env.HARNESS_STATUSLINE_WRAP;
  }
  return {
    wrap: typeof wrap === "string" && wrap.trim() ? wrap.trim() : null,
    noColor,
  };
}

function runWrappedStatusLine(wrapCmd, rawInput, opts = {}) {
  const depth = Number(opts.depth ?? process.env.HARNESS_STATUSLINE_DEPTH ?? 0);
  if (depth >= 1 || !wrapCmd || !String(wrapCmd).trim()) return "";
  const rawTimeout = Number(opts.wrapTimeoutMs ?? process.env.HARNESS_STATUSLINE_TIMEOUT_MS ?? 2500);
  const timeout = Number.isFinite(rawTimeout) && rawTimeout > 0 ? rawTimeout : 2500;
  try {
    const res = spawnSync(String(wrapCmd).trim(), {
      shell: true,
      input: rawInput == null ? "" : String(rawInput),
      encoding: "utf8",
      stdio: ["pipe", "pipe", "ignore"],
      timeout,
      env: { ...process.env, HARNESS_STATUSLINE_DEPTH: String(depth + 1) },
    });
    if (!res || res.stdout == null) return "";
    return String(res.stdout).replace(/(?:\r?\n)+$/, "");
  } catch {
    return "";
  }
}

function renderCombinedStatusLine(rawInput, opts = {}) {
  const raw = rawInput == null ? "" : String(rawInput);
  let payload = {};
  if (raw.trim()) {
    try {
      payload = JSON.parse(raw);
    } catch {
      payload = {};
    }
  }
  const wrapped = opts.wrap ? runWrappedStatusLine(opts.wrap, raw, opts) : "";
  const badge = renderStatusLine(payload, opts);
  return [wrapped, badge].filter(Boolean).join("\n");
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  let raw = "";
  try {
    raw = fs.readFileSync(0, "utf8");
  } catch {
    raw = "";
  }
  const line = renderCombinedStatusLine(raw, { wrap: args.wrap, noColor: args.noColor });
  if (line) process.stdout.write(line + "\n");
}

if (require.main === module) main();

module.exports = {
  findHarnessRoot,
  readHarnessVersion,
  readHarnessUpdate,
  readFreshness,
  formatHarnessBadge,
  renderStatusLine,
  parseArgs,
  runWrappedStatusLine,
  renderCombinedStatusLine,
};
