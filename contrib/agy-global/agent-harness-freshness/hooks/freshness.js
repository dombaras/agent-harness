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
const { execFileSync, spawnSync } = require("child_process");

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

function npmLatest(opts = {}) {
  const env = opts.env || process.env;
  if (env.AGENT_HARNESS_NO_UPDATE_CHECK === "1") return null;
  if (typeof opts.npmLatest === "function") return opts.npmLatest();
  const ttl = Math.min(recheckMs(env), DEFAULT_RECHECK_MS);
  try {
    const root = path.join(env.XDG_CACHE_HOME || path.join(os.homedir(), ".cache"), "opencode-agent-harness");
    const file = path.join(root, "npm-latest.json");
    if (ttl > 0) {
      const cached = readJson(file);
      const at = Date.parse(cached?.checkedAt);
      if (typeof cached?.version === "string" && Number.isFinite(at) && Date.now() - at < ttl) {
        return { version: cached.version, cached: true };
      }
    }
    const out = execFileSync(
      env.AGENT_HARNESS_NPM || "npm",
      ["view", "opencode-agent-harness", "version", "--json", "--fetch-timeout=5000", "--fetch-retries=0"],
      { encoding: "utf8", timeout: 10000, stdio: ["ignore", "pipe", "ignore"] }
    );
    const parsed = JSON.parse(String(out).trim());
    const version = typeof parsed === "string" && parsed.trim() ? parsed.trim() : null;
    if (!version) return null;
    atomicWrite(file, JSON.stringify({ checkedAt: new Date().toISOString(), version }) + "\n");
    return { version, cached: false };
  } catch {
    return null;
  }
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

function injectNotice(text, userMarkdown) {
  return {
    injectSteps: [
      {
        systemMessage: {
          systemMessage: text,
          ...(userMarkdown ? { metadata: { user_markdown: userMarkdown } } : {}),
        },
      },
    ],
  };
}

function evaluateTree(dir, opts = {}) {
  const env = opts.env || process.env;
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

  if (isPreInvocation && shouldThrottle(tree, now, recheckMs(env))) {
    return { action: "throttled", tree };
  }
  recordCheckStamp(tree, now);

  const local = readVersion(path.join(harnessHome, "package.json"));
  const npmProbe = npmLatest({ env, npmLatest: opts.npmLatest });
  const npm = npmProbe?.version || null;
  const latest = [local, npm].filter(Boolean).sort(cmpVer).pop() || null;
  if (!latest) return { action: "skip", reason: "no latest version source", tree };

  const source = npm && cmpVer(npm, local || "0") > 0 ? "npm" : "local";
  const have = readVersion(cfg);
  const agyPid = typeof opts.findAgyPid === "function" ? opts.findAgyPid() : findAgyPid(process.ppid);
  const identity = procIdentity(agyPid);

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
          `HARNESS FRESHNESS — do NOT begin work yet.\n\n${reason}\n\nNext steps:\n${advice}\n\nRelay this to the user and wait for instructions.`,
          `⚠ **harness v${have} → v${latest} blocked** — main checkout is stale.`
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
          `HARNESS FRESHNESS — do NOT begin work yet.\n\n${reason}\n\nNext steps:\n${advice}`,
          `⚠ **harness v${have} → v${latest} blocked** — branch \`${branch}\` has commits; rebase onto \`${ref}\`.`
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
          `HARNESS FRESHNESS — do NOT begin work yet.\n\n${reason}\n\nNext steps:\n${advice}`,
          `⚠ **harness v${have} → v${latest} blocked** — overlapping dirty files: ${overlap.join(", ")}.`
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
          `HARNESS FRESHNESS — fast-forward refresh failed: ${detail}\n\nRun: git -C ${tree} merge ${ref}`,
          `⚠ **harness v${have} → v${latest} blocked** — fast-forward failed.`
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
            "Restart agy when convenient so updated plugins, hooks, and rules load.",
          `↻ **harness v${active} → v${deployedNow}** applied on disk — restart \`agy\` to activate.`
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
        "HARNESS FRESHNESS — a git merge/rebase is in progress in the main checkout. Finish or abort it, then restart agy.",
        `⚠ **harness v${have} → v${latest} blocked** — merge/rebase in progress.`
      ),
    };
  }

  if (dry) {
    writeStatus(tree, { ...base, status: "stale-would-update" }, agyPid, identity);
    return { action: "stale-would-update", tree, have, latest };
  }

  writeStatus(tree, { ...base, status: "updating", source }, agyPid, identity);
  const runUpdate =
    opts.runUpdate ||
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
      return {
        action: "updated-main",
        tree,
        have: deployedNow,
        active,
        output: injectNotice(
          `HARNESS UPDATED — v${active} -> v${deployedNow} in ${tree} (committed + pushed via \`agent-harness update\`).\n` +
            "Restart agy so the updated plugins, hooks, and rules take effect.",
          `↻ **harness v${active} → v${deployedNow}** auto-deployed — restart \`agy\` to activate.`
        ),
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
  return {
    action: "blocked",
    reason: "update failed",
    tree,
    detail,
    output: injectNotice(
      `HARNESS FRESHNESS — auto-update failed (exit ${res?.status ?? 1}):\n${detail}\n\n` +
        `Fix upstream in templates/, or run:\n  ${shown} --accept-harness`,
      `⚠ **harness v${have} → v${latest} update failed** — run \`agent-harness doctor\` for details.`
    ),
  };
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

function main() {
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
};
