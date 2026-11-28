#!/usr/bin/env node
"use strict";
/*
 * agy-guard — Antigravity CLI (`agy`) lifecycle hook for `agent-harness`.
 *
 * Bridges Antigravity's native hook events (`SessionStart`, `PreToolUse`,
 * `Stop`) onto the target repository's own harness primitives (`lease-lib.js`
 * and `context-guard-core.js`), so both `opencode` and `agy` share one session
 * lease table, one main-checkout guard, and one safety floor without
 * duplicating rules.
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn, spawnSync } = require("child_process");

const CREDENTIAL_PATTERNS = [
  /(?:^|\/)\.ssh(?:\/|$)/,
  /(?:^|\/)\.aws(?:\/|$)/,
  /(?:^|\/)\.gnupg(?:\/|$)/,
  /(?:^|\/)\.config\/gh(?:\/|$)/,
  /(?:^|\/)\.docker(?:\/|$)/,
  /(?:^|\/)\.kube(?:\/|$)/,
  /(?:^|\/)\.netrc$/,
  /(?:^|\/)\.git-credentials$/,
  /(?:^|\/)\.config\/opencode\/auth\.json$/,
  /(?:^|\/)\.local\/share\/opencode\/auth\.json$/,
  /(?:^|\/)\.gemini\/antigravity-cli\/antigravity-oauth-token$/,
];

const PROTECTED_WRITE_PATTERNS = [
  ...CREDENTIAL_PATTERNS,
  /^\/etc(?:\/|$)/,
  /^\/proc(?:\/|$)/,
  /(?:^|\/)\.config\/opencode(?:\/|$)/,
  /(?:^|\/)\.local\/share\/opencode(?:\/|$)/,
  /(?:^|\/)\.config\/agent-harness(?:\/|$)/,
];

const DEFAULT_BRANCHES = new Set(["main", "master"]);

function expandHome(p, homeDir) {
  const s = String(p || "").trim();
  if (!s) return "";
  const home = homeDir || os.homedir();
  if (s === "~") return home;
  if (s.startsWith("~/") || s.startsWith("~\\")) return path.join(home, s.slice(2));
  return s;
}

function normalizePosix(p) {
  return String(p || "").replace(/\\/g, "/");
}

function isCredentialPath(target, homeDir) {
  const expanded = normalizePosix(expandHome(target, homeDir));
  if (!expanded) return false;
  return CREDENTIAL_PATTERNS.some((re) => re.test(expanded));
}

function isProtectedConfigWrite(target, homeDir) {
  const expanded = normalizePosix(expandHome(target, homeDir));
  if (!expanded) return false;
  return PROTECTED_WRITE_PATTERNS.some((re) => re.test(expanded));
}

function isCredentialCommand(command) {
  const cmd = String(command || "");
  if (!cmd) return false;
  const tokens = cmd.match(/(?:"[^"]*"|'[^']*'|\S+)/g) || [];
  for (const raw of tokens) {
    const tok = raw.replace(/^["']|["']$/g, "");
    if (isCredentialPath(tok)) return true;
    const eq = tok.indexOf("=");
    if (eq > 0 && isCredentialPath(tok.slice(eq + 1))) return true;
  }
  return false;
}

function isSudoCommand(command) {
  return /(?:^|[;&|\n(]\s*)sudo(?:\s|$)/.test(String(command || ""));
}

function sanitizeSessionId(raw) {
  const s = String(raw || "").trim().replace(/[^A-Za-z0-9._-]/g, "_");
  return s ? `agy_${s}` : "agy_unknown";
}

function findRepoRoot(startDir, fsMod) {
  const f = fsMod || fs;
  let dir = path.resolve(startDir || process.cwd());
  for (let i = 0; i < 64; i++) {
    if (
      f.existsSync(path.join(dir, ".git")) ||
      f.existsSync(path.join(dir, ".harness.json")) ||
      f.existsSync(path.join(dir, "scripts", "qa", "lease-lib.js"))
    ) {
      return dir;
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return path.resolve(startDir || process.cwd());
}

function loadHarnessModule(repoRoot, relParts, fallbackParts) {
  const candidates = [
    path.join(repoRoot, ...relParts),
    path.join(repoRoot, "templates", ...relParts),
  ];
  if (fallbackParts) {
    candidates.push(path.resolve(__dirname, ...fallbackParts));
  }
  for (const p of candidates) {
    if (fs.existsSync(p)) {
      return require(p);
    }
  }
  return null;
}

/* Walk `/proc/<pid>/stat` + `/proc/<pid>/comm` upward to find the live `agy`
 * CLI ancestor PID so `birthToken(pid)` tracks the CLI session, not this
 * short-lived hook process. Falls back to `process.ppid` off-Linux. */
function findAgyPid(startPid, fsMod) {
  const f = fsMod || fs;
  let pid = Number.isInteger(startPid) && startPid > 0 ? startPid : process.ppid;
  const fallback = pid > 0 ? pid : process.pid;
  for (let depth = 0; depth < 16 && pid > 1; depth++) {
    try {
      const comm = String(f.readFileSync(`/proc/${pid}/comm`, "utf8")).trim();
      if (/^(?:agy|antigravity(?:-cli)?)$/i.test(comm)) return pid;
      const stat = String(f.readFileSync(`/proc/${pid}/stat`, "utf8"));
      const close = stat.lastIndexOf(")");
      if (close === -1) break;
      const fields = stat.slice(close + 2).split(" ");
      const ppid = parseInt(fields[1], 10);
      if (!Number.isInteger(ppid) || ppid <= 1 || ppid === pid) break;
      pid = ppid;
    } catch {
      break;
    }
  }
  return fallback;
}

function checkoutKind(repoRoot, fsMod) {
  const f = fsMod || fs;
  try {
    return f.statSync(path.join(repoRoot, ".git")).isDirectory() ? "main" : "linked";
  } catch {
    return null;
  }
}

function currentBranch(repoRoot, runSync) {
  const exec = runSync || spawnSync;
  try {
    const r = exec("git", ["-C", repoRoot, "branch", "--show-current"], {
      encoding: "utf8",
      timeout: 3000,
    });
    return r && r.status === 0 ? String(r.stdout || "").trim() : "";
  } catch {
    return "";
  }
}

function isHarnessOwnedEdit(repoRoot, relPath, fsMod) {
  const f = fsMod || fs;
  if (f.existsSync(path.join(repoRoot, ".harness-dogfood"))) return false;
  const cfgPath = path.join(repoRoot, ".harness.json");
  if (!f.existsSync(cfgPath)) return false;
  try {
    const cfg = JSON.parse(f.readFileSync(cfgPath, "utf8"));
    const files = cfg && cfg.files && typeof cfg.files === "object" ? cfg.files : null;
    if (!files) return false;
    const key = normalizePosix(relPath).replace(/^\.\//, "");
    return Object.prototype.hasOwnProperty.call(files, key);
  } catch {
    return false;
  }
}

function isOnMainCheckout(repoRoot, guard, fsMod, runSync) {
  const f = fsMod || fs;
  if (!guard.mainEditGuardEnabled(path.join(repoRoot, guard.DOGFOOD_MARKER), (p) => f.existsSync(p))) {
    return false;
  }
  if (checkoutKind(repoRoot, f) !== "main") return false;
  const branch = currentBranch(repoRoot, runSync);
  return !branch || DEFAULT_BRANCHES.has(branch);
}

function runNodeScript(repoRoot, relScript, args, runSync, timeout) {
  const scriptPath = path.join(repoRoot, relScript);
  if (!fs.existsSync(scriptPath)) return "";
  const exec = runSync || spawnSync;
  try {
    const r = exec(process.execPath, [scriptPath, ...args], {
      cwd: repoRoot,
      encoding: "utf8",
      timeout: timeout || 8000,
    });
    return r && r.status === 0 ? String(r.stdout || "").trim() : "";
  } catch {
    return "";
  }
}

function ownedRunningServes(repoRoot, sid, fsMod) {
  const f = fsMod || fs;
  const dir = path.join(repoRoot, ".serve");
  if (!f.existsSync(dir)) return [];
  const out = [];
  try {
    for (const name of f.readdirSync(dir)) {
      if (!name.endsWith(".pid")) continue;
      try {
        const rec = JSON.parse(f.readFileSync(path.join(dir, name), "utf8"));
        if (rec && rec.sessionID === sid && Number.isInteger(rec.pid) && rec.pid > 0) {
          try {
            process.kill(rec.pid, 0);
            out.push(rec.name || name.replace(/\.pid$/, ""));
          } catch (err) {
            if (err && err.code === "EPERM") out.push(rec.name || name.replace(/\.pid$/, ""));
          }
        }
      } catch {
        /* ignore malformed pid record */
      }
    }
  } catch {
    /* ignore unreadable .serve */
  }
  return out;
}

function handleSessionStart(payload, ctx) {
  const { repoRoot, sid, agyPid, leaseLib, guard, fsMod, runSync } = ctx;
  if (leaseLib) {
    try {
      leaseLib.writeLease(repoRoot, sid, { pid: agyPid, runtime: "agy" });
    } catch {
      /* best-effort */
    }
  }

  const sections = [];
  const orientOut = runNodeScript(repoRoot, "scripts/orient.js", ["--brief"], runSync, 8000);
  if (orientOut) sections.push(orientOut);

  if (checkoutKind(repoRoot, fsMod) === "linked" && guard) {
    const branch = currentBranch(repoRoot, runSync);
    const feature = guard.featureFromBranch(branch);
    if (feature) {
      const ckptOut = runNodeScript(
        repoRoot,
        "scripts/checkpoint.js",
        ["resume", "--feature", feature],
        runSync,
        5000
      );
      if (ckptOut) sections.push(`Active worktree checkpoint (${feature}):\n${ckptOut}`);
    }
  }

  if (!sections.length) return {};
  return {
    injectSteps: [
      {
        systemMessage: {
          systemMessage: sections.join("\n\n"),
        },
      },
    ],
  };
}

function handlePreToolUse(payload, ctx) {
  const { repoRoot, sid, agyPid, leaseLib, guard, fsMod, runSync, homeDir } = ctx;
  if (leaseLib) {
    try {
      leaseLib.touchLease(repoRoot, sid, { pid: agyPid, runtime: "agy" });
    } catch {
      /* best-effort */
    }
  }

  const toolCall = payload && payload.toolCall && typeof payload.toolCall === "object" ? payload.toolCall : {};
  const toolName = String(toolCall.name || "").toLowerCase();
  const args = toolCall.args && typeof toolCall.args === "object" ? toolCall.args : {};

  if (toolName === "run_command") {
    const cmd = String(args.CommandLine || args.command || "");
    if (guard) {
      const selfPat = guard.shellSelfKill(cmd);
      if (selfPat) return { decision: "deny", reason: guard.SELFKILL_TEXT(selfPat) };
    }
    if (isSudoCommand(cmd)) {
      return {
        decision: "deny",
        reason: "HARNESS GUARD — `sudo` commands are blocked by policy.",
      };
    }
    if (isCredentialCommand(cmd)) {
      return {
        decision: "deny",
        reason: "HARNESS GUARD — shell access to credential paths is blocked by policy.",
      };
    }
    if (guard && isOnMainCheckout(repoRoot, guard, fsMod, runSync) && guard.isCodeMutationCommand(cmd)) {
      return {
        decision: "deny",
        reason: guard.mainEditText("bash", cmd),
      };
    }
    return {};
  }

  if (toolName === "edit_file" || toolName === "write_file") {
    const rawTarget = String(args.Path || args.path || args.filePath || args.file_path || "");
    if (isProtectedConfigWrite(rawTarget, homeDir)) {
      return {
        decision: "deny",
        reason: `HARNESS GUARD — writing protected path \`${rawTarget}\` is blocked by policy.`,
      };
    }
    if (rawTarget) {
      const absTarget = path.resolve(repoRoot, expandHome(rawTarget, homeDir));
      const rel = normalizePosix(path.relative(repoRoot, absTarget));
      if (rel && !rel.startsWith("..") && !path.isAbsolute(rel)) {
        if (isHarnessOwnedEdit(repoRoot, rel, fsMod)) {
          return {
            decision: "deny",
            reason:
              `HARNESS GUARD — \`${rel}\` is harness-owned (tracked in \`.harness.json\`). ` +
              "Fix upstream in `agent-harness/templates/` instead of hand-editing here.",
          };
        }
        if (
          guard &&
          isOnMainCheckout(repoRoot, guard, fsMod, runSync) &&
          guard.isCodePath(rel) &&
          !guard.isAllowedWriteTarget(rel)
        ) {
          return {
            decision: "deny",
            reason: guard.mainEditText("edit", rel),
          };
        }
      }
    }
    return {};
  }

  if (toolName === "read_file") {
    const rawTarget = String(args.Path || args.path || args.filePath || args.file_path || "");
    if (isCredentialPath(rawTarget, homeDir)) {
      return {
        decision: "deny",
        reason: `HARNESS GUARD — reading credential path \`${rawTarget}\` is blocked by policy.`,
      };
    }
    return {};
  }

  return {};
}

function handleStop(payload, ctx) {
  const { repoRoot, sid, fsMod, spawnDetached, warn } = ctx;
  if (payload && (payload.fullyIdle === false || payload.continuationActive === true)) {
    return {};
  }
  const serveScript = path.join(repoRoot, "scripts", "serve.js");
  if ((fsMod || fs).existsSync(serveScript)) {
    try {
      const launcher =
        spawnDetached ||
        ((cmd, argv, opts) => {
          const child = spawn(cmd, argv, {
            ...opts,
            detached: true,
            stdio: "ignore",
          });
          if (child && typeof child.unref === "function") child.unref();
        });
      launcher(process.execPath, [serveScript, "reap", "--quiet"], { cwd: repoRoot });
    } catch {
      /* best-effort */
    }
  }
  const liveOwned = ownedRunningServes(repoRoot, sid, fsMod);
  if (liveOwned.length) {
    const notice = `agy-guard: session ${sid} still owns running serve(s): ${liveOwned.join(", ")} — stop them with \`node scripts/serve.js stop-all\` when finished.`;
    if (typeof warn === "function") warn(notice);
    else process.stderr.write(notice + "\n");
  }
  return {};
}

function handleEvent(payload, deps = {}) {
  const data = payload && typeof payload === "object" ? payload : {};
  const fsMod = deps.fs || fs;
  const runSync = deps.spawnSync || spawnSync;
  const startDir =
    data.cwd ||
    (Array.isArray(data.workspacePaths) && data.workspacePaths[0]) ||
    process.cwd();
  const repoRoot = deps.repoRoot || findRepoRoot(startDir, fsMod);
  const leaseLib =
    deps.leaseLib !== undefined
      ? deps.leaseLib
      : loadHarnessModule(repoRoot, ["scripts", "qa", "lease-lib.js"], ["..", "..", "..", "..", "scripts", "qa", "lease-lib.js"]);
  const guard =
    deps.guard !== undefined
      ? deps.guard
      : loadHarnessModule(
          repoRoot,
          ["scripts", "qa", "context-guard-core.js"],
          ["..", "..", "..", "..", "scripts", "qa", "context-guard-core.js"]
        );
  const sid = sanitizeSessionId(data.conversationId);
  const agyPid = typeof deps.findAgyPid === "function" ? deps.findAgyPid() : findAgyPid(process.ppid, fsMod);
  const ctx = {
    repoRoot,
    sid,
    agyPid,
    leaseLib,
    guard,
    fsMod,
    runSync,
    spawnDetached: deps.spawnDetached,
    homeDir: deps.homeDir || os.homedir(),
    warn: deps.warn,
  };

  const eventName = String(data.hookEventName || "");
  if (eventName === "SessionStart") return handleSessionStart(data, ctx);
  if (eventName === "PreToolUse") return handlePreToolUse(data, ctx);
  if (eventName === "Stop") return handleStop(data, ctx);
  return {};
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
  findAgyPid,
  isCredentialPath,
  isProtectedConfigWrite,
  isCredentialCommand,
  isHarnessOwnedEdit,
  sanitizeSessionId,
};
