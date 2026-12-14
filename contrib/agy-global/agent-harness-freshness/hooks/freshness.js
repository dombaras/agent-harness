#!/usr/bin/env node
"use strict";
/*
 * agy-harness-freshness — machine-global Antigravity CLI (`agy`) plugin hook
 * mirroring `contrib/global-plugins/harness-freshness.ts` for OpenCode.
 *
 * Installed into `~/.gemini/config/plugins/agent-harness-freshness` by
 * `agent-harness install-global`, so it runs across EVERY harness-managed repo
 * regardless of what version that repo currently has deployed:
 *
 *   * main checkout stale      -> runs `agent-harness update --target <tree>`
 *                                 (deploy + commit + push, fail-closed on local edits)
 *   * linked worktree stale    -> if project main is current + worktree HEAD is
 *                                 ancestor of main + no overlapping dirty files,
 *                                 runs `git merge --ff-only <main>`
 *   * anything else            -> no mutation; writes `.serve/harness-freshness.json`
 *                                 (`status: "blocked"`) and injects a notice
 *
 * Writes the exact same `.serve/harness-update.json` and
 * `.serve/harness-freshness.json` contracts as OpenCode so `orient`, `doctor`,
 * OpenCode's TUI badge, and `agy`'s statusLine badge all agree.
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync, spawn, spawnSync } = require("child_process");

const UPDATE_SCHEMA = "harness-update/1";
const UPDATE_COMMAND = "npx opencode-agent-harness@latest update";
const DEFAULT_RECHECK_MS = 15 * 60 * 1000;
const CHECK_STAMP_FILE = "harness-freshness-agy-check.json";
const NOTICE_FILE = "harness-freshness-notice.json";

function defaultHarnessHome() {
  if (process.env.AGENT_HARNESS_HOME) return path.resolve(process.env.AGENT_HARNESS_HOME);
  // When symlinked from `<checkout>/contrib/agy-global/agent-harness-freshness/hooks/freshness.js`,
  // walk up to that checkout first if it carries `bin/agent-harness.js`.
  try {
    const real = fs.realpathSync(__filename);
    const candidate = path.resolve(path.dirname(real), "..", "..", "..", "..");
    if (fs.existsSync(path.join(candidate, "bin", "agent-harness.js"))) return candidate;
  } catch {
    /* fall back to ~/develop/agent-harness */
  }
  return path.join(os.homedir(), "develop", "agent-harness");
}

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

function readVersion(file) {
  const v = readJson(file)?.version;
  return typeof v === "string" && v.trim() ? v.trim() : null;
}

function harnessSourceVersion(tree) {
  const pkg = readJson(path.join(tree, "package.json"));
  return pkg?.name === "opencode-agent-harness" && typeof pkg.version === "string" && pkg.version.trim()
    ? pkg.version.trim()
    : null;
}

function atomicWrite(file, body) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, body, "utf8");
  fs.renameSync(tmp, file);
}

function writeTime(file) {
  try {
    return fs.statSync(file).mtimeMs;
  } catch {
    return null;
  }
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

function findAgyPid(startPid) {
  let pid = Number.isInteger(startPid) && startPid > 0 ? startPid : process.ppid;
  const fallback = pid > 0 ? pid : process.pid;
  for (let depth = 0; depth < 16 && pid > 1; depth++) {
    try {
      const comm = String(fs.readFileSync(`/proc/${pid}/comm`, "utf8")).trim();
      if (/^(?:agy|antigravity(?:-cli)?)$/i.test(comm)) return pid;
      const stat = String(fs.readFileSync(`/proc/${pid}/stat`, "utf8"));
      const close = stat.lastIndexOf(")");
      if (close === -1) break;
      const ppid = parseInt(stat.slice(close + 2).split(" ")[1], 10);
      if (!Number.isInteger(ppid) || ppid <= 1 || ppid === pid) break;
      pid = ppid;
    } catch {
      break;
    }
  }
  return fallback;
}

function git(cwd, args, timeout = 10000) {
  try {
    const out = execFileSync("git", ["-C", cwd, ...args], {
      encoding: "utf8",
      timeout,
      stdio: ["ignore", "pipe", "pipe"],
    });
    return { ok: true, out: String(out).trim(), err: "" };
  } catch (e) {
    return {
      ok: false,
      out: String(e?.stdout || "").trim(),
      err: String(e?.stderr || e?.message || "").trim(),
    };
  }
}

function recheckMs(env = process.env) {
  const raw = env.AGENT_HARNESS_RECHECK_MS;
  if (raw !== undefined && Number.isFinite(Number(raw)) && Number(raw) >= 0) return Number(raw);
  return DEFAULT_RECHECK_MS;
}

function stateDir(env = process.env) {
  const base = env.XDG_STATE_HOME || path.join(os.homedir(), ".local", "state");
  return path.join(base, "opencode-agent-harness");
}

function rememberTree(tree, env = process.env) {
  try {
    const dir = stateDir(env);
    const file = path.join(dir, "projects.json");
    const existing = readJson(file);
    const prev = Array.isArray(existing?.trees)
      ? existing.trees.filter((t) => typeof t === "string" && t.trim()).map((t) => t.trim())
      : [];
    const resolved = path.resolve(tree);
    const trees = [resolved, ...prev.filter((t) => path.resolve(t) !== resolved)].slice(0, 20);
    atomicWrite(
      file,
      JSON.stringify({ schema: "harness-projects/1", at: new Date().toISOString(), trees }, null, 2) + "\n"
    );
  } catch {
    /* best-effort observability */
  }
}

const NPM_PROBE_COOLDOWN_MS = 60 * 1000;
const UPDATING_COOLDOWN_MS = 60 * 1000;

function npmCacheFile(env = process.env) {
  const root = path.join(env.XDG_CACHE_HOME || path.join(os.homedir(), ".cache"), "opencode-agent-harness");
  return path.join(root, "npm-latest.json");
}

function npmProbeStampFile(env = process.env) {
  return path.join(path.dirname(npmCacheFile(env)), "npm-probe-spawned.json");
}

function readCachedNpmLatest(env = process.env, now = Date.now()) {
  const ttl = Math.min(recheckMs(env), DEFAULT_RECHECK_MS);
  const cached = readJson(npmCacheFile(env));
  if (!cached || typeof cached.version !== "string" || !cached.version.trim()) return null;
  const at = Date.parse(cached.checkedAt);
  const fresh = ttl > 0 && Number.isFinite(at) && now - at < ttl;
  return { version: cached.version.trim(), cached: true, fresh };
}

function spawnDetachedWorker(args, opts = {}) {
  const env = opts.env || process.env;
  if (env.AGENT_HARNESS_FRESHNESS_BG === "1") return false;
  const workerEnv = { ...env, AGENT_HARNESS_FRESHNESS_BG: "1" };
  if (typeof opts.spawnDetached === "function") {
    opts.spawnDetached(process.execPath, [__filename, ...args], { env: workerEnv });
    return true;
  }
  try {
    const child = spawn(process.execPath, [__filename, ...args], {
      detached: true,
      stdio: "ignore",
      env: workerEnv,
    });
    if (child && typeof child.on === "function") child.on("error", () => {});
    if (child && typeof child.unref === "function") child.unref();
    return true;
  } catch {
    return false;
  }
}

function maybeSpawnNpmProbe(tree, opts = {}) {
  const env = opts.env || process.env;
  if (env.AGENT_HARNESS_NO_UPDATE_CHECK === "1" || env.AGENT_HARNESS_FRESHNESS_BG === "1") return false;
  const now = Number.isFinite(opts.now) ? opts.now : Date.now();
  const stampFile = npmProbeStampFile(env);
  if (!opts.forceSpawnNpmProbe) {
    const stamp = readJson(stampFile);
    if (stamp && Number.isFinite(stamp.at) && now - stamp.at < NPM_PROBE_COOLDOWN_MS) {
      return false;
    }
  }
  try {
    atomicWrite(stampFile, JSON.stringify({ at: now }) + "\n");
  } catch {
    /* best-effort cooldown stamp */
  }
  const args = ["--bg-npm-probe"];
  if (tree) args.push("--tree", tree);
  return spawnDetachedWorker(args, opts);
}

/* Synchronous hook path is strictly cache-reading; `syncNpm: true` runs only
 * inside the detached `--bg-npm-probe` worker so `SessionStart` / `PreInvocation`
 * never stall on `npm view`. */
function npmLatest(opts = {}) {
  const env = opts.env || process.env;
  if (env.AGENT_HARNESS_NO_UPDATE_CHECK === "1") return null;
  if (typeof opts.npmLatest === "function") return opts.npmLatest();
  const now = Number.isFinite(opts.now) ? opts.now : Date.now();
  const cached = readCachedNpmLatest(env, now);

  if (opts.syncNpm === true) {
    try {
      const out = execFileSync(
        env.AGENT_HARNESS_NPM || "npm",
        ["view", "opencode-agent-harness", "version", "--json", "--fetch-timeout=5000", "--fetch-retries=0"],
        { encoding: "utf8", timeout: 10000, stdio: ["ignore", "pipe", "ignore"] }
      );
      const parsed = JSON.parse(String(out).trim());
      const version = typeof parsed === "string" && parsed.trim() ? parsed.trim() : null;
      if (!version) return null;
      atomicWrite(npmCacheFile(env), JSON.stringify({ checkedAt: new Date(now).toISOString(), version }) + "\n");
      return { version, cached: false };
    } catch {
      return null;
    }
  }

  if (!cached || !cached.fresh) {
    maybeSpawnNpmProbe(opts.tree || "", opts);
  }
  return cached ? { version: cached.version, cached: true } : null;
}

function runBgNpmProbe(tree, opts = {}) {
  const env = opts.env || process.env;
  const harnessHome = opts.harnessHome || defaultHarnessHome();
  const local = readVersion(path.join(harnessHome, "package.json"));
  const npmProbe = npmLatest({ ...opts, env, syncNpm: true });
  const npm = npmProbe?.version || null;
  const latest = [local, npm].filter(Boolean).sort(cmpVer).pop() || null;
  if (tree && latest && fs.existsSync(path.join(tree, ".harness.json"))) {
    publishProbe(tree, latest, npmProbe, local);
  }
  return { npmProbe, latest };
}

function publishProbe(tree, latest, npmProbe, checkout) {
  if (!latest) return;
  try {
    const deployed = readVersion(path.join(tree, ".harness.json"));
    if (!deployed) return;
    const npm =
      npmProbe && !(npmProbe.cached && checkout && cmpVer(npmProbe.version, checkout) < 0)
        ? npmProbe.version
        : null;
    const doc = {
      schema: UPDATE_SCHEMA,
      checkedAt: new Date().toISOString(),
      deployed,
      latest,
      npm,
      local: harnessSourceVersion(tree),
      checkout,
      command: UPDATE_COMMAND,
    };
    atomicWrite(path.join(tree, ".serve", "harness-update.json"), JSON.stringify(doc, null, 2) + "\n");
  } catch {
    /* best-effort */
  }
}

function writeStatus(tree, status, pid, identity) {
  try {
    const body =
      status.status === "blocked" && status.wrote === undefined
        ? { ...status, wrote: writeTime(path.join(tree, ".harness.json")) }
        : status;
    atomicWrite(
      path.join(tree, ".serve", "harness-freshness.json"),
      JSON.stringify(
        {
          pid,
          startedAt: Date.now(),
          pidBoot: identity?.boot,
          pidStart: identity?.start,
          runtime: "agy",
          ...body,
        },
        null,
        2
      ) + "\n"
    );
  } catch {
    /* best-effort */
  }
}

/* A notice is only meaningful while the verdict it explains is unresolved.
 * Once the update lands (or the tree evaluates as current) the persisted
 * notice is stale and must be removed, mirroring the OpenCode plugin. */
function clearNotice(tree) {
  try {
    fs.rmSync(path.join(tree, ".serve", NOTICE_FILE), { force: true });
  } catch {
    /* best-effort observability */
  }
}

function recordCheckStamp(tree, now) {
  try {
    atomicWrite(
      path.join(tree, ".serve", CHECK_STAMP_FILE),
      JSON.stringify({ checkedAt: now }) + "\n"
    );
  } catch {
    /* best-effort */
  }
}

function shouldThrottle(tree, now, windowMs) {
  if (windowMs <= 0) return false;
  const stamp = readJson(path.join(tree, ".serve", CHECK_STAMP_FILE));
  return Boolean(stamp && Number.isFinite(stamp.checkedAt) && now - stamp.checkedAt < windowMs);
}

function readNotice(tree) {
  return readJson(path.join(tree, ".serve", NOTICE_FILE));
}

function writePendingNotice(tree, notice) {
  try {
    atomicWrite(
      path.join(tree, ".serve", NOTICE_FILE),
      JSON.stringify({ pending: true, ...notice }, null, 2) + "\n"
    );
  } catch {
    /* best-effort */
  }
}

/* `agy 1.5.19` panics in `utils.scrubMessage` if `systemMessage.metadata` holds
 * a string (`metadata.user_markdown`: cannot convert string to message). Keep
 * `systemMessage` strictly `{ systemMessage: text }`. */
function injectNotice(text) {
  return {
    injectSteps: [
      {
        systemMessage: {
          systemMessage: text,
        },
      },
    ],
  };
}

function consumePendingNotice(tree, have, agyPid, identity) {
  const notice = readNotice(tree);
  if (!notice || notice.pending !== true || typeof notice.text !== "string" || !notice.text) {
    return null;
  }
  if (notice.status === "restart-needed") {
    const pidMismatch = Boolean(notice.pid && agyPid && notice.pid !== agyPid);
    const startMismatch = Boolean(notice.pidStart && identity?.start && notice.pidStart !== identity.start);
    clearNotice(tree);
    if (pidMismatch || startMismatch) return null;
    return {
      action: "notice",
      status: "restart-needed",
      tree,
      output: injectNotice(notice.text),
    };
  }
  if (notice.status === "blocked") {
    clearNotice(tree);
    if (have && notice.latest && cmpVer(have, notice.latest) >= 0) return null;
    return {
      action: "notice",
      status: "blocked",
      tree,
      output: injectNotice(notice.text),
    };
  }
  return null;
}

function applyMainUpdateSync(tree, params = {}) {
  const env = params.env || process.env;
  const now = Number.isFinite(params.now) ? params.now : Date.now();
  const harnessHome = params.harnessHome || defaultHarnessHome();
  const cliPath = params.cliPath || path.join(harnessHome, "bin", "agent-harness.js");
  const cfg = path.join(tree, ".harness.json");
  const have = params.have !== undefined ? params.have : readVersion(cfg);
  const local = params.local !== undefined ? params.local : readVersion(path.join(harnessHome, "package.json"));
  const npmProbe = params.npmProbe !== undefined ? params.npmProbe : readCachedNpmLatest(env, now);
  const latest = params.latest || [local, npmProbe?.version].filter(Boolean).sort(cmpVer).pop() || null;
  const source = params.source || (npmProbe?.version && cmpVer(npmProbe.version, local || "0") > 0 ? "npm" : "local");
  const agyPid = params.agyPid || findAgyPid(process.ppid);
  const identity = params.identity !== undefined ? params.identity : procIdentity(agyPid);
  const base = params.base || { have, latest, tree, main: tree, kind: "main" };
  const persistNotice = Boolean(params.persistNotice);

  const runUpdate =
    params.runUpdate ||
    ((targetTree) => {
      const bin = fs.existsSync(cliPath)
        ? process.execPath
        : env.AGENT_HARNESS_NPX || (process.platform === "win32" ? "npx.cmd" : "npx");
      const args = fs.existsSync(cliPath)
        ? [cliPath, "update", "--target", targetTree]
        : ["--yes", `opencode-agent-harness@${latest}`, "update", "--target", targetTree];
      return spawnSync(bin, args, { cwd: targetTree, encoding: "utf8", timeout: 22000 });
    });

  const shown = fs.existsSync(cliPath)
    ? `node ${cliPath} update --target ${tree}`
    : `npx --yes opencode-agent-harness@${latest} update --target ${tree}`;
  const res = runUpdate(tree, latest);
  if (res && res.status === 0) {
    clearNotice(tree);
    const deployedNow = readVersion(cfg) || latest;
    const active = have && have !== deployedNow ? have : null;
    if (active) {
      writeStatus(
        tree,
        {
          status: "restart-needed",
          have: deployedNow,
          active,
          latest: deployedNow,
          wrote: writeTime(cfg),
          source,
          at: new Date(now).toISOString(),
        },
        agyPid,
        identity
      );
      publishProbe(tree, deployedNow, npmProbe, local);
      const text =
        `HARNESS UPDATED — v${active} -> v${deployedNow} in ${tree} (committed + pushed via \`agent-harness update\`).\n` +
        "Restart agy so the updated plugins, hooks, and rules take effect.";
      if (persistNotice) {
        writePendingNotice(tree, {
          status: "restart-needed",
          text,
          have: deployedNow,
          active,
          latest: deployedNow,
          pid: agyPid,
          pidBoot: identity?.boot,
          pidStart: identity?.start,
          at: new Date(now).toISOString(),
        });
      }
      return {
        action: "updated-main",
        tree,
        have: deployedNow,
        active,
        output: injectNotice(text),
      };
    }
    writeStatus(tree, { ...base, status: "current", have: deployedNow, latest: deployedNow, source }, agyPid, identity);
    return { action: "current", tree, have: deployedNow, latest: deployedNow };
  }

  const combined = `${res?.stdout || ""}\n${res?.stderr || ""}\n${res?.error?.message || ""}`
    .trim()
    .split(/\r?\n/)
    .filter((l) => l.trim());
  const detail =
    combined.length <= 6
      ? combined.join("\n")
      : [...combined.slice(0, 3), "…", ...combined.slice(-2)].join("\n");
  writeStatus(tree, { ...base, status: "blocked", reason: "update failed", source, detail }, agyPid, identity);
  const text =
    `HARNESS FRESHNESS — auto-update failed (exit ${res?.status ?? 1}):\n${detail}\n\n` +
    `Fix upstream in templates/, or run:\n  ${shown} --accept-harness`;
  if (persistNotice) {
    writePendingNotice(tree, {
      status: "blocked",
      text,
      have,
      latest,
      pid: agyPid,
      pidBoot: identity?.boot,
      pidStart: identity?.start,
      at: new Date(now).toISOString(),
    });
  }
  return {
    action: "blocked",
    reason: "update failed",
    tree,
    detail,
    output: injectNotice(text),
  };
}

function evaluateTree(dir, opts = {}) {
  const env = opts.env || process.env;
  if (String(env.AGENT_HARNESS_ORCHESTRATOR_WORKER || process.env.AGENT_HARNESS_ORCHESTRATOR_WORKER || "") === "1") {
    return { action: "passive", reason: "orchestrator worker — preflight owns git state" };
  }
  const now = Number.isFinite(opts.now) ? opts.now : Date.now();
  const harnessHome = opts.harnessHome || defaultHarnessHome();
  const cliPath = path.join(harnessHome, "bin", "agent-harness.js");
  const dry = opts.dry !== undefined ? Boolean(opts.dry) : env.AGENT_HARNESS_FRESHNESS === "dry";
  const isPreInvocation = opts.eventName === "PreInvocation";

  const top = git(dir, ["rev-parse", "--show-toplevel"]);
  if (!top.ok || !top.out) return { action: "skip", reason: "not a git repo" };
  const tree = top.out;
  const cfg = path.join(tree, ".harness.json");
  if (!fs.existsSync(cfg)) return { action: "skip", reason: "no .harness.json" };

  const have = readVersion(cfg);
  const agyPid = typeof opts.findAgyPid === "function" ? opts.findAgyPid() : findAgyPid(process.ppid);
  const identity = procIdentity(agyPid);

  const pending = consumePendingNotice(tree, have, agyPid, identity);
  if (pending) return pending;

  if (isPreInvocation && shouldThrottle(tree, now, recheckMs(env))) {
    return { action: "throttled", tree };
  }
  recordCheckStamp(tree, now);

  const local = readVersion(path.join(harnessHome, "package.json"));
  const npmProbe = npmLatest({
    env,
    npmLatest: opts.npmLatest,
    tree,
    now,
    spawnDetached: opts.spawnDetached,
    forceSpawnNpmProbe: opts.forceSpawnNpmProbe,
    syncNpm: opts.syncNpm,
  });
  const npm = npmProbe?.version || null;
  const latest = [local, npm].filter(Boolean).sort(cmpVer).pop() || null;
  if (!latest) return { action: "skip", reason: "no latest version source", tree };

  const source = npm && cmpVer(npm, local || "0") > 0 ? "npm" : "local";

  rememberTree(tree, env);
  publishProbe(tree, latest, npmProbe, local);

  if (have && cmpVer(have, latest) >= 0) {
    clearNotice(tree);
    writeStatus(tree, { status: "current", have, latest, at: new Date(now).toISOString() }, agyPid, identity);
    return { action: "current", tree, have, latest };
  }

  const wl = git(tree, ["worktree", "list", "--porcelain"]);
  const first = (wl.out || "").split(/\r?\n/).find((l) => l.startsWith("worktree "));
  const mainTop = first ? first.slice("worktree ".length).trim() : tree;
  const mainHave = readVersion(path.join(mainTop, ".harness.json"));
  const isWorktree = path.resolve(mainTop) !== path.resolve(tree);
  const base = { have, latest, tree, main: mainTop, kind: isWorktree ? "worktree" : "main" };

  if (isWorktree) {
    if (!mainHave || cmpVer(mainHave, latest) < 0) {
      writeStatus(tree, { ...base, status: "blocked", reason: "project main checkout stale" }, agyPid, identity);
      const reason =
        `This worktree is on harness v${have} (latest v${latest}), but the project's MAIN checkout ` +
        `(${mainTop}) is stale${mainHave ? ` at v${mainHave}` : ""}.`;
      const advice = `  node ${cliPath} update --target ${mainTop}\n  # then restart agy so this worktree can fast-forward.`;
      return {
        action: "blocked",
        reason: "project main checkout stale",
        tree,
        output: injectNotice(
          `HARNESS FRESHNESS — do NOT begin work yet.\n\n${reason}\n\nNext steps:\n${advice}\n\nRelay this to the user and wait for instructions.`
        ),
      };
    }

    const ref = git(mainTop, ["rev-parse", "--abbrev-ref", "HEAD"]).out || "main";
    if (!git(tree, ["merge-base", "--is-ancestor", "HEAD", ref]).ok) {
      writeStatus(tree, { ...base, status: "blocked", reason: "branch has its own commits" }, agyPid, identity);
      const branch = git(tree, ["rev-parse", "--abbrev-ref", "HEAD"]).out || "HEAD";
      const reason = `This worktree's branch (${branch}) has commits of its own, so the harness refresh needs a merge/rebase, not a fast-forward.`;
      const advice = `  git -C ${tree} rebase ${ref}\n  # then restart agy to load v${latest}.`;
      return {
        action: "blocked",
        reason: "branch has its own commits",
        tree,
        output: injectNotice(
          `HARNESS FRESHNESS — do NOT begin work yet.\n\n${reason}\n\nNext steps:\n${advice}`
        ),
      };
    }

    const incoming = new Set(
      git(tree, ["diff", "--name-only", `HEAD..${ref}`]).out.split(/\r?\n/).filter(Boolean)
    );
    const dirty = git(tree, ["status", "--porcelain"])
      .out.split(/\r?\n/)
      .filter(Boolean)
      .map((l) => l.slice(3).trim().replace(/^"(.*)"$/, "$1"));
    const overlap = dirty.filter((f) => incoming.has(f));
    if (overlap.length) {
      writeStatus(tree, { ...base, status: "blocked", reason: "overlapping local changes", overlap }, agyPid, identity);
      const reason = `Local changes overlap files a harness refresh would touch: ${overlap.join(", ")}.`;
      const advice = `  commit or stash them, then restart agy to auto-refresh.`;
      return {
        action: "blocked",
        reason: "overlapping local changes",
        tree,
        output: injectNotice(
          `HARNESS FRESHNESS — do NOT begin work yet.\n\n${reason}\n\nNext steps:\n${advice}`
        ),
      };
    }

    if (dry) {
      writeStatus(tree, { ...base, status: "stale-would-ff", ref }, agyPid, identity);
      return { action: "stale-would-ff", tree, have, latest, ref };
    }

    const m = git(tree, ["merge", "--ff-only", ref], 30000);
    if (!m.ok) {
      const detail = (m.err || m.out || "unknown").split(/\r?\n/)[0];
      writeStatus(tree, { ...base, status: "blocked", reason: "fast-forward failed", detail }, agyPid, identity);
      return {
        action: "blocked",
        reason: "fast-forward failed",
        tree,
        output: injectNotice(
          `HARNESS FRESHNESS — fast-forward refresh failed: ${detail}\n\nRun: git -C ${tree} merge ${ref}`
        ),
      };
    }

    clearNotice(tree);
    const deployedNow = readVersion(cfg) || latest;
    const active = have && have !== deployedNow ? have : null;
    if (active) {
      writeStatus(
        tree,
        {
          status: "restart-needed",
          have: deployedNow,
          active,
          latest: deployedNow,
          wrote: writeTime(cfg),
          ref,
          at: new Date(now).toISOString(),
        },
        agyPid,
        identity
      );
      publishProbe(tree, deployedNow, npmProbe, local);
      return {
        action: "refreshed-worktree",
        tree,
        have: deployedNow,
        active,
        output: injectNotice(
          `HARNESS UPDATED — v${active} -> v${deployedNow} in ${tree} (fast-forwarded ${ref}).\n` +
            "Restart agy when convenient so updated plugins, hooks, and rules load."
        ),
      };
    }
    clearNotice(tree);
    writeStatus(tree, { ...base, status: "current", have: deployedNow, latest: deployedNow, ref }, agyPid, identity);
    return { action: "current", tree, have: deployedNow, latest: deployedNow };
  }

  // Main checkout stale: run the sanctioned `agent-harness update --target <tree>`
  // which deploys, auto-commits `chore(harness): ...`, and pushes — failing
  // closed on hand-edited harness files or in-progress merges.
  const inProgress =
    fs.existsSync(path.join(tree, ".git", "MERGE_HEAD")) ||
    fs.existsSync(path.join(tree, ".git", "rebase-merge")) ||
    fs.existsSync(path.join(tree, ".git", "rebase-apply"));
  if (inProgress) {
    writeStatus(tree, { ...base, status: "blocked", reason: "git operation in progress" }, agyPid, identity);
    return {
      action: "blocked",
      reason: "git operation in progress",
      tree,
      output: injectNotice(
        "HARNESS FRESHNESS — a git merge/rebase is in progress in the main checkout. Finish or abort it, then restart agy."
      ),
    };
  }

  if (dry) {
    writeStatus(tree, { ...base, status: "stale-would-update" }, agyPid, identity);
    return { action: "stale-would-update", tree, have, latest };
  }

  if (typeof opts.runUpdate === "function" || opts.syncUpdate === true) {
    writeStatus(tree, { ...base, status: "updating", source }, agyPid, identity);
    return applyMainUpdateSync(tree, {
      have,
      latest,
      source,
      cliPath,
      harnessHome,
      env,
      now,
      agyPid,
      identity,
      npmProbe,
      local,
      base,
      runUpdate: opts.runUpdate,
      persistNotice: Boolean(opts.persistNotice),
    });
  }

  const existing = readJson(path.join(tree, ".serve", "harness-freshness.json"));
  if (
    existing &&
    existing.status === "updating" &&
    Number.isFinite(existing.startedAt) &&
    now - existing.startedAt < UPDATING_COOLDOWN_MS
  ) {
    return { action: "updating-main", tree, have, latest, alreadyRunning: true };
  }

  writeStatus(tree, { ...base, status: "updating", source, at: new Date(now).toISOString() }, agyPid, identity);
  spawnDetachedWorker(
    [
      "--bg-update-main",
      "--tree",
      tree,
      "--latest",
      latest,
      "--have",
      have || "",
      "--source",
      source,
      "--agy-pid",
      String(agyPid),
      "--harness-home",
      harnessHome,
    ],
    opts
  );
  return { action: "updating-main", tree, have, latest, detached: true };
}

function handleEvent(payload, opts = {}) {
  const data = payload && typeof payload === "object" ? payload : {};
  const dir =
    data.cwd ||
    (Array.isArray(data.workspacePaths) && data.workspacePaths[0]) ||
    process.cwd();
  const res = evaluateTree(dir, { ...opts, eventName: data.hookEventName || "" });
  return res && res.output ? res.output : {};
}

function flagVal(argv, name) {
  const i = argv.indexOf(name);
  return i >= 0 && i + 1 < argv.length ? argv[i + 1] : "";
}

function main() {
  const argv = process.argv.slice(2);
  if (argv.includes("--bg-npm-probe")) {
    const tree = flagVal(argv, "--tree");
    try {
      runBgNpmProbe(tree);
    } catch {
      /* background probe is best-effort */
    }
    return;
  }
  if (argv.includes("--bg-update-main")) {
    const tree = flagVal(argv, "--tree");
    if (!tree) return;
    const latest = flagVal(argv, "--latest") || undefined;
    const have = flagVal(argv, "--have") || null;
    const source = flagVal(argv, "--source") || undefined;
    const rawPid = Number(flagVal(argv, "--agy-pid"));
    const agyPid = Number.isInteger(rawPid) && rawPid > 0 ? rawPid : undefined;
    const harnessHome = flagVal(argv, "--harness-home") || undefined;
    try {
      applyMainUpdateSync(tree, {
        have,
        latest,
        source,
        agyPid,
        harnessHome,
        persistNotice: true,
      });
    } catch {
      /* background update failure is best-effort */
    }
    return;
  }

  let raw = "";
  try {
    raw = fs.readFileSync(0, "utf8");
  } catch {
    raw = "";
  }
  let payload = {};
  if (raw.trim()) {
    try {
      payload = JSON.parse(raw);
    } catch {
      payload = {};
    }
  }
  let out = {};
  try {
    out = handleEvent(payload) || {};
  } catch {
    out = {};
  }
  process.stdout.write(JSON.stringify(out) + "\n");
}

if (require.main === module) main();

module.exports = {
  handleEvent,
  evaluateTree,
  clearNotice,
  cmpVer,
  defaultHarnessHome,
  injectNotice,
  consumePendingNotice,
  readCachedNpmLatest,
  runBgNpmProbe,
  applyMainUpdateSync,
};
