#!/usr/bin/env node
"use strict";
/*
 * agy-guard — Antigravity CLI (`agy`) lifecycle hook for `agent-harness`.
 *
 * Bridges Antigravity's native hook events (`SessionStart`, `PreToolUse`,
 * `PostToolUse`, `PreInvocation`, `Stop`) onto the target repository's own
 * harness primitives (`lease-lib.js`, `context-guard-core.js`, `capacity-lib.js`,
 * `checkpoint-fallback.js`, `run-loop.js`), so both `opencode` and `agy` enforce
 * the same leases, branch-switch guard, main-checkout guard + worktree reroot,
 * WSL2 capacity envelope, oversized state-doc guard, shell hygiene blocks,
 * turn/loop/no-state/failure/todo/band tracking, `.agents/context-resume.json`
 * auto-resume, bounded Stop verification continuation, guard-events telemetry,
 * and fallback checkpoints.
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
const GUARD_LOG_REL = path.join(".agents", "guard-events.jsonl");
const ORCHESTRATION_REL = path.join(".agents", "memory", "orchestration.md");

const AGY_EDIT_TOOLS = new Set([
  "edit_file",
  "write_file",
  "replace_file_content",
  "multi_replace_file_content",
  "write_to_file",
]);
const AGY_READ_TOOLS = new Set(["read_file", "view_file"]);
const AGY_TODO_TOOLS = new Set(["update_steps", "todowrite"]);
const PATH_ARG_KEYS = ["Path", "TargetFile", "filePath", "file_path", "path"];
const CMD_ARG_KEYS = ["CommandLine", "command"];
const TRANSCRIPT_TAIL_BYTES = 262144;
const VALID_RAW_CONV_ID_RE = /^[A-Za-z0-9._-]{4,128}$/;

/* `agy` parses hook stdout as protojson and requires `decision` on
 * `PreToolUse`; an empty object leaves it unset and the CLI fails closed with
 * an empty reason ("tool call denied by pre-tool hook:"). Every allowed path
 * must return an explicit allow. */
function allowDecision(overwrite) {
  return overwrite && Object.keys(overwrite).length > 0
    ? { decision: "allow", overwrite }
    : { decision: "allow" };
}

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

function extractArg(args, keys) {
  if (!args || typeof args !== "object") return { key: keys[0], value: "" };
  for (const k of keys) {
    if (args[k] != null && String(args[k]) !== "") {
      return { key: k, value: String(args[k]) };
    }
  }
  return { key: keys[0], value: "" };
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

function loadHarnessModule(repoRoot, relParts, fallbackParts, opts) {
  const candidates = [
    path.join(repoRoot, ...relParts),
    path.join(repoRoot, "templates", ...relParts),
  ];
  if (fallbackParts) {
    candidates.push(path.resolve(__dirname, ...fallbackParts));
  }
  const requireExports = Boolean(opts && opts.requireExports);
  for (const p of candidates) {
    if (fs.existsSync(p)) {
      try {
        if (requireExports && !fs.readFileSync(p, "utf8").includes("module.exports")) {
          continue;
        }
        return require(p);
      } catch {
        /* try next candidate */
      }
    }
  }
  return null;
}

function getRunLoop(ctx) {
  if (ctx.runLoop !== undefined) return ctx.runLoop;
  ctx.runLoop = loadHarnessModule(
    ctx.repoRoot,
    ["scripts", "qa", "run-loop.js"],
    ["..", "..", "..", "..", "scripts", "qa", "run-loop.js"],
    { requireExports: true }
  );
  return ctx.runLoop;
}

function getCheckpoint(ctx) {
  if (ctx.checkpoint !== undefined) return ctx.checkpoint;
  ctx.checkpoint = loadHarnessModule(
    ctx.repoRoot,
    ["scripts", "checkpoint.js"],
    ["..", "..", "..", "..", "scripts", "checkpoint.js"],
    { requireExports: true }
  );
  return ctx.checkpoint;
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

function checkoutKindForPath(targetPath, fsMod) {
  const f = fsMod || fs;
  let dir = path.resolve(targetPath);
  while (dir !== path.dirname(dir) && !f.existsSync(dir)) dir = path.dirname(dir);
  try {
    if (f.existsSync(dir) && !f.statSync(dir).isDirectory()) dir = path.dirname(dir);
  } catch {
    return null;
  }
  for (let i = 0; i < 64; i++) {
    try {
      return f.statSync(path.join(dir, ".git")).isDirectory() ? "main" : "linked";
    } catch {
      /* keep walking up */
    }
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
  return null;
}

function repoRootOfPath(targetPath, fsMod) {
  const f = fsMod || fs;
  let dir = path.resolve(targetPath);
  while (dir !== path.dirname(dir) && !f.existsSync(dir)) dir = path.dirname(dir);
  try {
    if (f.existsSync(dir) && !f.statSync(dir).isDirectory()) dir = path.dirname(dir);
  } catch {
    return null;
  }
  for (let i = 0; i < 64; i++) {
    if (f.existsSync(path.join(dir, ".git"))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
  return null;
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

function logGuardEvent(ctx, event) {
  if (!ctx.guard || typeof ctx.guard.formatGuardEvent !== "function") return;
  try {
    const file = path.join(ctx.repoRoot, GUARD_LOG_REL);
    const f = ctx.fsMod || fs;
    f.mkdirSync(path.dirname(file), { recursive: true });
    f.appendFileSync(
      file,
      ctx.guard.formatGuardEvent({ ...event, root: ctx.repoRoot, runtime: "agy" }),
      "utf8"
    );
  } catch {
    /* telemetry is best-effort */
  }
}

function launchDetached(ctx, relScript, args) {
  const f = ctx.fsMod || fs;
  const scriptPath = path.join(ctx.repoRoot, relScript);
  if (!f.existsSync(scriptPath)) return false;
  try {
    const launcher =
      ctx.spawnDetached ||
      ((cmd, argv, opts) => {
        const child = spawn(cmd, argv, {
          ...opts,
          detached: true,
          stdio: "ignore",
        });
        if (child && typeof child.on === "function") child.on("error", () => {});
        if (child && typeof child.unref === "function") child.unref();
      });
    launcher(process.execPath, [scriptPath, ...args], { cwd: ctx.repoRoot });
    return true;
  } catch {
    return false;
  }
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

function inferActiveFeature(ctx) {
  const { repoRoot, guard, fsMod, runSync } = ctx;
  const branch = currentBranch(repoRoot, runSync);
  if (guard && typeof guard.featureFromBranch === "function") {
    const fromBranch = guard.featureFromBranch(branch);
    if (fromBranch) return fromBranch;
  }
  try {
    const f = fsMod || fs;
    const backlogPath = path.join(repoRoot, "BACKLOG.md");
    if (!f.existsSync(backlogPath)) return null;
    const text = f.readFileSync(backlogPath, "utf8");
    const section = (text.split(/^##\s*In progress\s*$/m)[1] || "").split(/^##\s/m)[0];
    const ids = [...section.matchAll(/^\|\s*([Ff]-\d+)\s*\|/gm)].map((m) => m[1].toUpperCase());
    return ids.length === 1 ? ids[0] : null;
  } catch {
    return null;
  }
}

function writeHeartbeat(ctx, activity) {
  if (!ctx.fallback || typeof ctx.fallback.writeHeartbeat !== "function") return;
  try {
    ctx.fallback.writeHeartbeat({
      root: ctx.repoRoot,
      sessionID: ctx.sid,
      feature: inferActiveFeature(ctx),
      pid: ctx.agyPid,
      activity,
    });
  } catch {
    /* best-effort */
  }
}

function stateFilePath(repoRoot, sid) {
  return path.join(repoRoot, ".serve", "sessions", `${sid}.state.json`);
}

function loadSessionState(ctx) {
  const { repoRoot, sid, guard, fsMod } = ctx;
  if (!guard || typeof guard.createSessionState !== "function") return null;
  const f = fsMod || fs;
  const file = stateFilePath(repoRoot, sid);
  try {
    if (f.existsSync(file)) {
      const parsed = JSON.parse(f.readFileSync(file, "utf8"));
      if (typeof guard.deserializeSessionState === "function") {
        return guard.deserializeSessionState(parsed);
      }
    }
  } catch {
    /* corrupt state file resets cleanly */
  }
  return guard.createSessionState();
}

function saveSessionState(ctx, state) {
  const { repoRoot, sid, guard, fsMod } = ctx;
  if (!state || !guard || typeof guard.serializeSessionState !== "function") return false;
  const f = fsMod || fs;
  const file = stateFilePath(repoRoot, sid);
  try {
    f.mkdirSync(path.dirname(file), { recursive: true });
    f.writeFileSync(file, JSON.stringify(guard.serializeSessionState(state)) + "\n", "utf8");
    return true;
  } catch {
    return false;
  }
}

function loadThresholds(ctx) {
  const { repoRoot, guard, fsMod } = ctx;
  const f = fsMod || fs;
  let text = "";
  try {
    const p = path.join(repoRoot, ORCHESTRATION_REL);
    if (f.existsSync(p)) text = f.readFileSync(p, "utf8");
  } catch {
    text = "";
  }
  return guard && typeof guard.parseThresholds === "function"
    ? guard.parseThresholds(text)
    : { turns: {}, stuck: {}, request: {}, todo: {} };
}

function sessionWorktreeRoot(ctx, parentSid) {
  const { repoRoot, sid, leaseLib, fsMod, homeDir } = ctx;
  if (!leaseLib || typeof leaseLib.readWorktree !== "function") return null;
  const f = fsMod || fs;
  const candidates = [sid];
  if (parentSid && parentSid !== sid) candidates.push(parentSid);
  for (const id of candidates) {
    try {
      const ptr = leaseLib.readWorktree(repoRoot, id);
      if (!ptr) continue;
      const abs = path.resolve(expandHome(ptr, homeDir));
      if (f.existsSync(abs) && f.statSync(abs).isDirectory() && checkoutKind(abs, f) === "linked") {
        return abs;
      }
    } catch {
      /* ignore invalid pointer */
    }
  }
  return null;
}

function commandTargetsLinkedWorktree(command, repoRoot, guard, fsMod) {
  if (!guard) return false;
  const cd = typeof guard.rerootBash === "function" ? guard.rerootBash(command) : null;
  if (cd && cd.workdir) {
    const abs = path.resolve(repoRoot, expandHome(cd.workdir));
    if (checkoutKindForPath(abs, fsMod) === "linked") return true;
  }
  if (typeof guard.classifyCommand === "function") {
    const { contentCode, gitOps } = guard.classifyCommand(command);
    if (!contentCode && gitOps.length > 0) {
      return gitOps.every((op) => {
        if (!op.target) return false;
        const abs = path.resolve(repoRoot, expandHome(op.target));
        return checkoutKindForPath(abs, fsMod) === "linked";
      });
    }
  }
  return false;
}

function readLatestTranscriptTokens(transcriptPath, fsMod) {
  const p = String(transcriptPath || "").trim();
  if (!p) return null;
  const f = fsMod || fs;
  try {
    if (!f.existsSync(p)) return null;
    const stat = f.statSync(p);
    if (!stat || !stat.size) return null;
    let text = "";
    if (stat.size > TRANSCRIPT_TAIL_BYTES && typeof f.openSync === "function" && typeof f.readSync === "function") {
      const offset = stat.size - TRANSCRIPT_TAIL_BYTES;
      const buf = Buffer.alloc(TRANSCRIPT_TAIL_BYTES);
      const fd = f.openSync(p, "r");
      try {
        const bytesRead = f.readSync(fd, buf, 0, TRANSCRIPT_TAIL_BYTES, offset);
        text = buf.slice(0, bytesRead).toString("utf8");
      } finally {
        if (typeof f.closeSync === "function") f.closeSync(fd);
      }
      const nl = text.indexOf("\n");
      if (nl >= 0) text = text.slice(nl + 1);
    } else {
      text = f.readFileSync(p, "utf8");
    }
    const lines = text.split(/\r?\n/);
    for (let i = lines.length - 1; i >= 0; i--) {
      const line = lines[i].trim();
      if (!line) continue;
      let entry;
      try {
        entry = JSON.parse(line);
      } catch {
        continue;
      }
      if (!entry) continue;
      if (entry.type === "CHECKPOINT") {
        // `/compact` appends a CHECKPOINT step before the next PLANNER_RESPONSE.
        // Treat it as a fresh compacted window so we never read stale pre-compact
        // token totals and lock out a freshly compacted session (F-170).
        const stepIndex = Number.isFinite(Number(entry.step_index)) ? Number(entry.step_index) : null;
        return {
          input: Number(entry.output_tokens) || 0,
          cache: { read: 0, write: 0 },
          compacted: true,
          stepIndex,
        };
      }
      if (entry.type !== "PLANNER_RESPONSE") continue;
      const hasAny =
        Number.isFinite(Number(entry.input_tokens)) ||
        Number.isFinite(Number(entry.cache_read_tokens)) ||
        Number.isFinite(Number(entry.cache_write_tokens)) ||
        Number.isFinite(Number(entry.cache_creation_tokens));
      if (!hasAny) continue;
      return {
        input: Number(entry.input_tokens) || 0,
        cache: {
          read: Number(entry.cache_read_tokens) || 0,
          write: Number(entry.cache_write_tokens ?? entry.cache_creation_tokens) || 0,
        },
        compacted: false,
      };
    }
  } catch {
    /* best-effort transcript read */
  }
  return null;
}

function resolveHandoffPath(ctx, feature) {
  const { repoRoot, featureResolver } = ctx;
  if (!feature) return null;
  try {
    if (featureResolver && typeof featureResolver.resolveFeature === "function") {
      const resolved = featureResolver.resolveFeature(repoRoot, feature);
      if (resolved && resolved.file) return resolved.file;
    }
  } catch {
    /* fall back to default path */
  }
  return path.join(repoRoot, ".agents", "handoffs", `${feature}.md`);
}

function readTextSafe(filePath, fsMod) {
  if (!filePath) return "";
  const f = fsMod || fs;
  try {
    return f.readFileSync(filePath, "utf8");
  } catch {
    return "";
  }
}

function inProgressHandoffStems(repoRoot, featureResolver, fsMod) {
  const map = new Map();
  if (!featureResolver || typeof featureResolver.handoffStem !== "function") return map;
  const text = readTextSafe(path.join(repoRoot, "BACKLOG.md"), fsMod);
  if (!text) return map;
  const section = (text.split(/^##\s*In progress\s*$/m)[1] || "").split(/^##\s/m)[0];
  for (const raw of section.split(/\r?\n/)) {
    const line = raw.trim();
    if (!/^\|.*\|$/.test(line)) continue;
    if (/^\|(\s*:?-+:?\s*\|)+\s*$/.test(line)) continue;
    const cells = line.slice(1, -1).split("|").map((cell) => cell.trim());
    const id = cells[0] || "";
    if (!/^[A-Za-z]+-\d+$/.test(id)) continue;
    const stem = featureResolver.handoffStem(cells[3] || "");
    if (stem) map.set(stem.toLowerCase(), id.toUpperCase());
  }
  return map;
}

function mainResumeCandidates(ctx, root) {
  const { guard, featureResolver, fsMod } = ctx;
  const checkpoint = getCheckpoint(ctx);
  const f = fsMod || fs;
  if (!guard || !checkpoint || typeof checkpoint.splitCheckpoint !== "function") return [];
  const stems = inProgressHandoffStems(root, featureResolver, f);
  const dir = path.join(root, ".agents", "handoffs");
  let names = [];
  try {
    names = f.readdirSync(dir);
  } catch {
    return [];
  }
  const out = [];
  for (const name of names) {
    if (!name.toLowerCase().endsWith(".md") || name.toLowerCase() === "readme.md") continue;
    const file = path.join(dir, name);
    const text = readTextSafe(file, f);
    if (!text) continue;
    const parts = checkpoint.splitCheckpoint(text);
    if (!parts.body) continue;
    const cp = checkpoint.parseBlock(parts.body);
    const cpCount = Number(cp.checkpoint_count) || 0;
    if (cpCount <= 0) continue;
    const meta = checkpoint.parseBlock((parts.before || "") + "\n" + (parts.after || ""));
    const outcome = meta.outcome ? String(meta.outcome).trim().toLowerCase() : "";
    if (outcome === "shipped" || outcome === "resolved") continue;
    const stem = name.slice(0, -3);
    const feature = guard.featureFromBranch(stem) || stems.get(stem.toLowerCase()) || null;
    if (!feature) continue;
    let updated = 0;
    try {
      updated = f.statSync(file).mtimeMs;
    } catch {
      continue;
    }
    out.push({
      feature,
      handoff: `${stem}.md`,
      checkpointCount: cpCount,
      session: cp.session ? String(cp.session) : null,
      updated,
      landed: false,
    });
  }
  return out;
}

function writeAgyContextResume(ctx, state, tokens) {
  const { repoRoot, sid, guard, leaseLib, fsMod, runSync } = ctx;
  const runLoop = getRunLoop(ctx);
  if (!guard || !runLoop || typeof guard.contextResumeMarker !== "function") {
    return { written: false, reason: "missing core module" };
  }
  const f = fsMod || fs;
  const kind = checkoutKind(repoRoot, f);
  try {
    if (kind === "linked") {
      const feature = guard.featureFromBranch(currentBranch(repoRoot, runSync));
      if (!feature) return { written: false, reason: "no feature on branch" };
      const handoffFile = resolveHandoffPath(ctx, feature);
      const handoff = readTextSafe(handoffFile, f);
      if (!runLoop.hasResumableCheckpoint(handoff)) {
        logGuardEvent(ctx, {
          kind: "context-resume-skip",
          sessionID: sid,
          feature,
          reason: "no resumable checkpoint (no checkpoint_count/next_action in the handoff)",
        });
        return { written: false, reason: "no resumable checkpoint" };
      }
      const marker = guard.contextResumeMarker({
        feature,
        handoff: path.basename(handoffFile || `${feature}.md`),
        sessionID: sid,
        tokens,
        checkpointCount: runLoop.checkpointCount(handoff),
        at: new Date().toISOString(),
      });
      const file = path.join(repoRoot, guard.CONTEXT_RESUME_REL);
      f.mkdirSync(path.dirname(file), { recursive: true });
      f.writeFileSync(file, JSON.stringify(marker, null, 2) + "\n", "utf8");
      try {
        if (typeof guard.durableContextResumePath === "function") {
          const durable = guard.durableContextResumePath(repoRoot, feature);
          f.mkdirSync(path.dirname(durable), { recursive: true });
          f.writeFileSync(durable, JSON.stringify(marker, null, 2) + "\n", "utf8");
        }
      } catch {
        /* durable mirror is best-effort */
      }
      logGuardEvent(ctx, {
        kind: "context-resume",
        sessionID: sid,
        feature,
        tokens: marker.tokens,
        checkpointCount: marker.checkpoint_count,
      });
      return { written: true, marker };
    }

    if (kind === "main") {
      const root = repoRootOfPath(repoRoot, f) || repoRoot;
      let others = [];
      try {
        others =
          leaseLib && typeof leaseLib.otherLiveLeases === "function"
            ? leaseLib.otherLiveLeases(root, sid)
            : leaseLib && typeof leaseLib.liveLeases === "function"
              ? leaseLib.liveLeases(root).filter((r) => r.sessionID !== sid)
              : [];
      } catch {
        others = [];
      }
      if (others.length > 0) {
        logGuardEvent(ctx, {
          kind: "context-resume-skip",
          sessionID: sid,
          reason: "another live session shares the main checkout",
          others: others.map((r) => r.sessionID),
        });
        return { written: false, reason: "another live session shares the main checkout" };
      }
      const candidate = guard.selectMainResumeCandidate({
        sessionID: sid,
        sessionStartedAt: state ? state.startedAt : null,
        candidates: mainResumeCandidates(ctx, root),
      });
      if (!candidate.feature) {
        logGuardEvent(ctx, { kind: "context-resume-skip", sessionID: sid, reason: candidate.reason });
        return { written: false, reason: candidate.reason };
      }
      const marker = guard.contextResumeMarker({
        feature: candidate.feature,
        handoff: candidate.handoff,
        sessionID: sid,
        tokens,
        checkpointCount: candidate.checkpointCount,
        at: new Date().toISOString(),
        main: true,
      });
      const file = path.join(root, guard.CONTEXT_RESUME_REL);
      f.mkdirSync(path.dirname(file), { recursive: true });
      f.writeFileSync(file, JSON.stringify(marker, null, 2) + "\n", "utf8");
      logGuardEvent(ctx, {
        kind: "context-resume",
        sessionID: sid,
        feature: candidate.feature,
        tokens: marker.tokens,
        checkpointCount: marker.checkpoint_count,
        main: true,
      });
      return { written: true, marker };
    }
  } catch {
    /* best-effort handshake */
  }
  return { written: false, reason: "unsupported checkout" };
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

function rawConversationId(payload) {
  const raw = payload && typeof payload.conversationId === "string" ? payload.conversationId.trim() : "";
  return VALID_RAW_CONV_ID_RE.test(raw) ? raw : "";
}

function resolveAgySummariesDbPath(ctx) {
  const env = (ctx && ctx.env) || process.env;
  if (env.AGY_DB) return String(env.AGY_DB);
  if (env.AGY_DATA_DIR) return path.join(String(env.AGY_DATA_DIR), "conversation_summaries.db");
  const home = (ctx && ctx.homeDir) || os.homedir();
  return path.join(home, ".gemini", "antigravity-cli", "conversation_summaries.db");
}

/* Detect `invoke_subagent` children that carry no persona grant (F-170):
 * checks injectable resolver, payload fields, env override, and finally a
 * fast read-only parameterized SQLite lookup in `conversation_summaries.db`.
 * Returns `{ isChild, parentSessionId, confirmedPrimary }` or null. */
function resolveSubagentParent(payload, ctx) {
  const p = payload && typeof payload === "object" ? payload : {};
  const env = (ctx && ctx.env) || process.env;
  const f = (ctx && ctx.fsMod) || fs;

  if (ctx && typeof ctx.resolveParentConversation === "function") {
    try {
      const injected = ctx.resolveParentConversation(p, ctx);
      if (injected && typeof injected === "object") {
        if (injected.isChild || injected.parentConversationId || Number(injected.nestingDepth) > 0) {
          const par = injected.parentConversationId ? sanitizeSessionId(injected.parentConversationId) : null;
          return { isChild: true, parentSessionId: par, confirmedPrimary: false };
        }
        if (injected.confirmedPrimary) {
          return { isChild: false, parentSessionId: null, confirmedPrimary: true };
        }
        return null;
      }
      if (typeof injected === "string" && injected.trim()) {
        return { isChild: true, parentSessionId: sanitizeSessionId(injected.trim()), confirmedPrimary: false };
      }
      return null;
    } catch {
      return null;
    }
  }

  const payloadParent = String(p.parentConversationId || p.parent_conversation_id || "").trim();
  if (payloadParent) {
    return { isChild: true, parentSessionId: sanitizeSessionId(payloadParent), confirmedPrimary: false };
  }
  if (Number(p.nestingDepth ?? p.nesting_depth) > 0) {
    return { isChild: true, parentSessionId: null, confirmedPrimary: false };
  }

  const envParent = String(env.AGY_PARENT_CONVERSATION_ID || "").trim();
  if (envParent) {
    return { isChild: true, parentSessionId: sanitizeSessionId(envParent), confirmedPrimary: false };
  }

  const convId = rawConversationId(p);
  if (!convId) return null;
  const dbPath = resolveAgySummariesDbPath(ctx);
  if (!dbPath || !f.existsSync(dbPath)) return null;

  try {
    const sqlite = require("node:sqlite");
    if (!sqlite || typeof sqlite.DatabaseSync !== "function") return null;
    const db = new sqlite.DatabaseSync(dbPath, { readOnly: true });
    try {
      const row = db
        .prepare("SELECT parent_conversation_id, nesting_depth FROM conversation_summaries WHERE conversation_id = ? LIMIT 1")
        .get(convId);
      if (!row) return null;
      const parentRaw = row.parent_conversation_id ? String(row.parent_conversation_id).trim() : "";
      if (parentRaw) {
        return { isChild: true, parentSessionId: sanitizeSessionId(parentRaw), confirmedPrimary: false };
      }
      if (Number(row.nesting_depth) > 0) {
        return { isChild: true, parentSessionId: null, confirmedPrimary: false };
      }
      return { isChild: false, parentSessionId: null, confirmedPrimary: true };
    } finally {
      try {
        db.close();
      } catch {
        /* ignore close error */
      }
    }
  } catch {
    return null;
  }
}

/* Remove ONLY the active primary lease `.json` on idle Stop so completed/idle
 * conversations do not poison sibling `context-resume` or branch-switch checks,
 * while preserving `.state.json` and `.worktree` for multi-turn resumption
 * (`touchLease` re-creates `.json` on the next active event). */
function releasePrimaryLease(ctx) {
  const { repoRoot, sid, leaseLib, fsMod } = ctx;
  if (!leaseLib || typeof leaseLib.leaseDir !== "function") return false;
  const f = fsMod || fs;
  try {
    f.rmSync(path.join(leaseLib.leaseDir(repoRoot), `${sid}.json`), { force: true });
    return true;
  } catch {
    return false;
  }
}

function writeFallbackForFeature(ctx, state, feature, stopReason) {
  const { repoRoot, sid, fallback, featureResolver } = ctx;
  if (!feature || !fallback || typeof fallback.writeFallbackCheckpoint !== "function") {
    return { written: false, count: null, reason: "no feature or fallback module" };
  }
  let handoffPath;
  try {
    if (featureResolver && typeof featureResolver.resolveFeature === "function") {
      const resolved = featureResolver.resolveFeature(repoRoot, feature);
      if (resolved && resolved.file) handoffPath = resolved.file;
    }
  } catch {
    /* fall back to default handoff path */
  }
  try {
    const result = fallback.writeFallbackCheckpoint({
      root: repoRoot,
      feature,
      handoffPath,
      sessionID: sid,
      stopReason,
      baselineCount: state ? state.baselineCheckpointCount : null,
      sessionStartedAt: state ? state.startedAt : null,
      filesChanged:
        typeof fallback.gitFilesChanged === "function" ? fallback.gitFilesChanged(repoRoot) : [],
    });
    logGuardEvent(ctx, {
      kind: "auto-checkpoint",
      sessionID: sid,
      feature,
      stopReason,
      written: result.written,
      count: result.count,
      reason: result.reason,
    });
    return result;
  } catch {
    return { written: false, count: null, reason: "write failed" };
  }
}

function handleSessionStart(payload, ctx) {
  const { repoRoot, sid, agyPid, leaseLib, guard, personaLib, fsMod, runSync, env } = ctx;
  const f = fsMod || fs;
  const personaRes =
    personaLib && typeof personaLib.resolvePersonaBinding === "function"
      ? personaLib.resolvePersonaBinding(repoRoot, sid, payload, { env, fs: f })
      : { active: false, binding: null };
  const pendingParent =
    !personaRes.active && personaLib && typeof personaLib.inferPendingParent === "function"
      ? personaLib.inferPendingParent(repoRoot, sid, agyPid, leaseLib, f)
      : null;
  const subagentInfo = !personaRes.active && !pendingParent ? resolveSubagentParent(payload, ctx) : null;
  const isChild = personaRes.active || Boolean(pendingParent) || Boolean(subagentInfo && subagentInfo.isChild);

  if (leaseLib) {
    try {
      leaseLib.pruneLeases(repoRoot);
    } catch {
      /* best-effort */
    }
    try {
      const leaseMeta = isChild
        ? {
            pid: agyPid,
            runtime: "agy",
            role: "child",
            parentSessionId:
              (personaRes.binding && personaRes.binding.parentSessionId) ||
              pendingParent ||
              (subagentInfo && subagentInfo.parentSessionId) ||
              null,
            persona: (personaRes.binding && personaRes.binding.persona) || null,
            grantId: (personaRes.binding && personaRes.binding.grantId) || null,
            parentChecked: true,
          }
        : {
            pid: agyPid,
            runtime: "agy",
            ...(subagentInfo && subagentInfo.confirmedPrimary ? { parentChecked: true } : {}),
          };
      leaseLib.writeLease(repoRoot, sid, leaseMeta);
    } catch {
      /* best-effort */
    }
  }

  // Child workflow sessions skip redundant main housekeeping so startup stays fast.
  if (!isChild) {
    // Mirror OpenCode's session-start housekeeping: detached board sync and
    // update-probe refresh so BACKLOG.md and `.serve/harness-update.json` stay fresh.
    launchDetached(ctx, "scripts/backlog.js", ["sync"]);
    launchDetached(ctx, "scripts/harness-update.js", ["refresh", "--root", repoRoot, "--force"]);
    writeHeartbeat(ctx, "session start");

    if (guard && !f.existsSync(stateFilePath(repoRoot, sid))) {
      const state = loadSessionState(ctx);
      if (state) {
        state.startedAt = Date.now();
        const feature = inferActiveFeature(ctx);
        const runLoop = feature ? getRunLoop(ctx) : null;
        if (feature && runLoop && typeof runLoop.checkpointCount === "function") {
          const handoffText = readTextSafe(resolveHandoffPath(ctx, feature), f);
          const count = runLoop.checkpointCount(handoffText);
          state.baselineCheckpointCount = Number.isFinite(count) ? count : null;
        }
        saveSessionState(ctx, state);
      }
    }
  }

  const sections = [];
  const orientOut = runNodeScript(repoRoot, "scripts/orient.js", ["--brief"], runSync, 8000);
  if (orientOut) {
    sections.push(orientOut);
    logGuardEvent(ctx, { kind: "orient", sessionID: sid, bytes: orientOut.length });
  }

  if (checkoutKind(repoRoot, f) === "linked" && guard) {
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
  const { repoRoot, sid, agyPid, leaseLib, guard, capacity, personaLib, fsMod, runSync, homeDir, env } = ctx;
  const f = fsMod || fs;
  const personaRes =
    personaLib && typeof personaLib.resolvePersonaBinding === "function"
      ? personaLib.resolvePersonaBinding(repoRoot, sid, payload, { env, fs: f })
      : { active: false, binding: null };
  const binding = personaRes && personaRes.active ? personaRes.binding || { invalidGrant: true } : null;
  const childLease = !binding ? isChildSession(ctx, payload) : false;
  const isChild = Boolean(binding) || childLease;

  if (leaseLib) {
    try {
      let existingLease = null;
      if (typeof leaseLib.readLeases === "function") {
        existingLease = leaseLib.readLeases(repoRoot).find((r) => r.sessionID === sid) || null;
      }
      const leaseMeta =
        binding && !binding.invalidGrant
          ? {
              pid: agyPid,
              runtime: "agy",
              role: "child",
              parentSessionId: binding.parentSessionId || null,
              persona: binding.persona || null,
              grantId: binding.grantId || null,
              parentChecked: true,
            }
          : childLease
            ? {
                pid: agyPid,
                runtime: "agy",
                role: "child",
                parentSessionId: (existingLease && existingLease.parentSessionId) || null,
                parentChecked: true,
              }
            : { pid: agyPid, runtime: "agy" };
      leaseLib.touchLease(repoRoot, sid, leaseMeta);
      if (binding && !binding.invalidGrant) {
        if (existingLease && (!existingLease.role || !existingLease.persona || (!existingLease.parentSessionId && binding.parentSessionId))) {
          leaseLib.writeLease(repoRoot, sid, leaseMeta);
        }
      }
    } catch {
      /* best-effort */
    }
  }

  const toolCall = payload && payload.toolCall && typeof payload.toolCall === "object" ? payload.toolCall : {};
  const toolName = String(toolCall.name || "").toLowerCase();
  const args = toolCall.args && typeof toolCall.args === "object" ? toolCall.args : {};
  writeHeartbeat(ctx, `tool:${toolName || "unknown"}`);

  if (binding && personaLib && typeof personaLib.checkPersonaToolAccess === "function") {
    const targetOrCmd =
      toolName === "run_command"
        ? extractArg(args, CMD_ARG_KEYS).value
        : extractArg(args, PATH_ARG_KEYS).value;
    const acl = personaLib.checkPersonaToolAccess(binding, toolName, targetOrCmd, { repoRoot, homeDir });
    if (acl && !acl.allow) {
      logGuardEvent(ctx, {
        kind: "persona-acl",
        sessionID: sid,
        persona: binding.persona || "unknown",
        tool: toolName,
        target: acl.target || null,
        reason: acl.code || "denied",
      });
      return { decision: "deny", reason: acl.reason };
    }
  }

  const wtDir = sessionWorktreeRoot(ctx, binding ? binding.parentSessionId : null);
  const state = !isChild ? loadSessionState(ctx) : null;
  const thresholds = !isChild && state ? loadThresholds(ctx) : null;

  // Track finalization carve-out even if initiated slightly before wrap-up, and
  // enforce Stage 1 mechanical wrap-up gate past `agy_wrap_up_tokens` (F-170).
  if (!isChild && state && guard) {
    if (
      toolName === "run_command" &&
      typeof guard.isAgyFinalizationCommand === "function" &&
      guard.isAgyFinalizationCommand(extractArg(args, CMD_ARG_KEYS).value) &&
      !state.capFinalizing
    ) {
      state.capFinalizing = true;
      saveSessionState(ctx, state);
    }
    if (
      state.capWrapUpActive &&
      typeof guard.agyContextCapEnabled === "function" &&
      guard.agyContextCapEnabled(env) &&
      typeof guard.isAgyWrapUpToolCall === "function"
    ) {
      const wrapCheck = guard.isAgyWrapUpToolCall(toolName, args, {
        repoRoot,
        homeDir,
        tokens: state.requestTokens,
        wrapUpTokens: thresholds?.agyCap?.agy_wrap_up_tokens,
        feature: inferActiveFeature(ctx),
      });
      if (!wrapCheck.allow) {
        logGuardEvent(ctx, {
          kind: "context-cap-deny",
          sessionID: sid,
          tool: toolName,
          tokens: state.requestTokens,
          wrapUpTurns: state.capWrapUpTurns,
        });
        return { decision: "deny", reason: wrapCheck.reason };
      }
      if (wrapCheck.finalizing && !state.capFinalizing) {
        state.capFinalizing = true;
        saveSessionState(ctx, state);
        logGuardEvent(ctx, {
          kind: "context-cap-finalize-carveout",
          sessionID: sid,
          tool: toolName,
          tokens: state.requestTokens,
        });
      }
    }
  }

  if (toolName === "run_command") {
    const cmdArg = extractArg(args, CMD_ARG_KEYS);
    let cmd = cmdArg.value;
    let pendingOverwrite = null;
    let rerootedToWorktree = false;

    // 1. Branch-switch guard when another live session shares this checkout.
    if (guard && leaseLib && typeof guard.branchSwitch === "function") {
      let sw = null;
      try {
        sw = guard.branchSwitch(cmd);
      } catch {
        sw = null;
      }
      if (sw) {
        let others = [];
        try {
          others =
            typeof leaseLib.otherLiveLeases === "function"
              ? leaseLib.otherLiveLeases(repoRoot, sid, {
                  parentSessionId: binding ? binding.parentSessionId || null : null,
                })
              : leaseLib.liveLeases(repoRoot).filter((r) => r.sessionID !== sid);
        } catch {
          others = [];
        }
        if (others.length > 0) {
          const ids = others.map((r) => r.sessionID);
          logGuardEvent(ctx, { kind: "branch-switch", sessionID: sid, ref: sw.ref, others: ids });
          return { decision: "deny", reason: guard.branchSwitchText(sw.ref, ids) };
        }
      }
    }

    // 2. `pkill -f` self-kill guard.
    if (guard) {
      const selfPat = guard.shellSelfKill(cmd);
      if (selfPat) {
        logGuardEvent(ctx, { kind: "self-kill", sessionID: sid, pattern: selfPat });
        return { decision: "deny", reason: guard.SELFKILL_TEXT(selfPat) };
      }
    }

    // 3. `sudo` and credential-path shell access.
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

    // 4. Worktree reroot (`overwrite`) or main-checkout code mutation deny.
    if (wtDir && guard && typeof guard.rewriteAgyCommandForWorktree === "function") {
      const rewritten = guard.rewriteAgyCommandForWorktree(cmd, wtDir, repoRoot);
      if (rewritten) {
        cmd = rewritten.command;
        pendingOverwrite = { [cmdArg.key]: cmd };
        rerootedToWorktree = true;
        logGuardEvent(ctx, { kind: "reroot", sessionID: sid, via: rewritten.via, dir: wtDir });
      }
    }
    if (
      !rerootedToWorktree &&
      guard &&
      isOnMainCheckout(repoRoot, guard, f, runSync) &&
      guard.isCodeMutationCommand(cmd) &&
      !commandTargetsLinkedWorktree(cmd, repoRoot, guard, f)
    ) {
      const feature = inferActiveFeature(ctx);
      logGuardEvent(ctx, {
        kind: "main-edit",
        sessionID: sid,
        tool: "run_command",
        commandHash: typeof guard.shortHash === "function" ? guard.shortHash(cmd) : null,
      });
      return {
        decision: "deny",
        reason: guard.mainEditText("bash", cmd, feature, { runtime: "agy" }),
      };
    }

    // 5. Machine capacity guard (WSL2 heavy-tier / RAM envelope).
    if (capacity && env.AGENT_CAPACITY_DISABLE !== "1") {
      try {
        const label = capacity.classifyHeavy(cmd);
        if (label) {
          const sample = capacity.sample(repoRoot);
          const longLived = capacity.isLongLivedHeavy(cmd);
          const ev = capacity.evaluate(sample, {
            pendingHeavy: longLived ? 1 : 0,
            pendingLive: longLived ? 1 : 0,
          });
          if (!ev.ok && !/--force\b/.test(cmd)) {
            logGuardEvent(ctx, {
              kind: "capacity",
              sessionID: sid,
              label,
              reasons: ev.reasons,
              blocked: true,
            });
            return { decision: "deny", reason: capacity.heavyBlockText(label, ev, sample) };
          }
        }
      } catch {
        /* capacity sampling is best-effort */
      }
    }

    // 6. Shell hygiene blocks (bare `cat`/`ls` and hand-rolled `sleep`/poll loops).
    if (guard && typeof guard.toolBlockEnabled === "function" && guard.toolBlockEnabled(env)) {
      const repeat = typeof guard.repeatInspectBlock === "function" ? guard.repeatInspectBlock(cmd) : null;
      if (repeat) {
        const msg = guard.inspectBlockText(repeat, { runtime: "agy" });
        logGuardEvent(ctx, { kind: "tool-block", sessionID: sid, tool: repeat });
        return { decision: "deny", reason: msg };
      }
      const poll = typeof guard.pollCommand === "function" ? guard.pollCommand(cmd) : null;
      if (poll) {
        const msg = guard.pollBlockText(poll, { runtime: "agy" });
        logGuardEvent(ctx, { kind: "poll", sessionID: sid, mode: poll, blocked: true });
        return { decision: "deny", reason: msg };
      }
    }

    // 7. Primary-session loop, tool-choice, poll, and gate-rerun tracking.
    if (state && guard) {
      const inspect = typeof guard.inspectCommand === "function" ? guard.inspectCommand(cmd) : null;
      if (inspect && typeof guard.noteInspect === "function") {
        const rearm = guard.noteInspect(state, inspect, thresholds?.stuck?.inspect_rearm_every);
        if (rearm.fire) {
          logGuardEvent(ctx, { kind: "tool-choice", sessionID: sid, tool: inspect, rearm: true, count: rearm.count });
        }
      }
      const dump = typeof guard.dumpCommand === "function" ? guard.dumpCommand(cmd) : null;
      if (dump && !state.dumpFlagged) {
        state.dumpFlagged = true;
        state.dumpPending = true;
        logGuardEvent(ctx, { kind: "tool-choice", sessionID: sid, tool: dump, dump: true });
      }
      if (typeof guard.notePollCall === "function") {
        const pollNote = guard.notePollCall(state, cmd);
        if (pollNote.firstFlag) logGuardEvent(ctx, { kind: "poll", sessionID: sid, mode: pollNote.kind });
      }
      if (typeof guard.noteGateRun === "function") {
        const gateNote = guard.noteGateRun(state, cmd, thresholds?.stuck?.gate_rerun_turns);
        if (gateNote.fire) {
          logGuardEvent(ctx, { kind: "gate-rerun", sessionID: sid, gate: gateNote.key, count: gateNote.count });
        }
      }
      if (typeof guard.noteToolCall === "function") {
        const loopNote = guard.noteToolCall(state, toolName, { ...args, [cmdArg.key]: cmd }, thresholds?.stuck);
        if (loopNote.firstFlag) {
          logGuardEvent(ctx, { kind: "loop", sessionID: sid, tool: toolName, count: loopNote.count, keyHash: loopNote.keyHash });
        }
      }
      saveSessionState(ctx, state);
    }

    return allowDecision(pendingOverwrite);
  }

  if (AGY_EDIT_TOOLS.has(toolName)) {
    const pathArg = extractArg(args, PATH_ARG_KEYS);
    let targetPath = pathArg.value;
    let pendingOverwrite = null;

    if (isProtectedConfigWrite(targetPath, homeDir)) {
      return {
        decision: "deny",
        reason: `HARNESS GUARD — writing protected path \`${targetPath}\` is blocked by policy.`,
      };
    }

    if (targetPath) {
      const absTarget = path.resolve(repoRoot, expandHome(targetPath, homeDir));
      const rel = normalizePosix(path.relative(repoRoot, absTarget));
      if (rel && !rel.startsWith("..") && !path.isAbsolute(rel)) {
        if (isHarnessOwnedEdit(repoRoot, rel, f)) {
          return {
            decision: "deny",
            reason:
              `HARNESS GUARD — \`${rel}\` is harness-owned (tracked in \`.harness.json\`). ` +
              "Fix upstream in `agent-harness/templates/` instead of hand-editing here.",
          };
        }

        let rerooted = false;
        if (wtDir && guard && typeof guard.rewriteAgyFilePathForWorktree === "function") {
          const rw = guard.rewriteAgyFilePathForWorktree(targetPath, repoRoot, wtDir, homeDir);
          if (rw) {
            targetPath = rw.path;
            pendingOverwrite = { [pathArg.key]: rw.path };
            rerooted = true;
            logGuardEvent(ctx, { kind: "reroot", sessionID: sid, via: rw.via, dir: wtDir, target: rw.rel });
          }
        }

        if (
          !rerooted &&
          guard &&
          isOnMainCheckout(repoRoot, guard, f, runSync) &&
          checkoutKindForPath(absTarget, f) === "main" &&
          guard.isCodePath(rel) &&
          !guard.isAllowedWriteTarget(rel)
        ) {
          const feature = inferActiveFeature(ctx);
          logGuardEvent(ctx, { kind: "main-edit", sessionID: sid, tool: toolName, target: rel });
          return {
            decision: "deny",
            reason: guard.mainEditText("edit", rel, feature, { runtime: "agy" }),
          };
        }
      }
    }

    if (state && guard && typeof guard.noteToolCall === "function") {
      const loopNote = guard.noteToolCall(state, toolName, { ...args, [pathArg.key]: targetPath }, thresholds?.stuck);
      if (loopNote.firstFlag) {
        logGuardEvent(ctx, { kind: "loop", sessionID: sid, tool: toolName, count: loopNote.count, keyHash: loopNote.keyHash });
      }
      saveSessionState(ctx, state);
    }

    return allowDecision(pendingOverwrite);
  }

  if (AGY_READ_TOOLS.has(toolName)) {
    const pathArg = extractArg(args, PATH_ARG_KEYS);
    const rawTarget = pathArg.value;
    if (isCredentialPath(rawTarget, homeDir)) {
      return {
        decision: "deny",
        reason: `HARNESS GUARD — reading credential path \`${rawTarget}\` is blocked by policy.`,
      };
    }
    // Oversized `.agents/**` state-doc pre-read guard (F-059).
    if (rawTarget && guard && typeof guard.stateDocPath === "function") {
      try {
        const rel = guard.stateDocPath(rawTarget, repoRoot);
        if (rel) {
          const abs = path.resolve(repoRoot, rel);
          const bytes = f.statSync(abs).size;
          const rangeArgs = {
            offset: args.StartLine != null ? args.StartLine : args.offset,
            limit: args.EndLine != null ? args.EndLine : args.limit,
          };
          const decision = guard.stateDocReadDecision({
            filePath: rel,
            root: repoRoot,
            args: rangeArgs,
            bytes,
            env,
          });
          if (decision && decision.block) {
            const msg = guard.stateDocReadText(decision, f.readFileSync(abs, "utf8"), {
              runtime: "agy",
              absPath: abs,
            });
            logGuardEvent(ctx, { kind: "tool-block", sessionID: sid, tool: toolName, stateDoc: true });
            return { decision: "deny", reason: msg };
          }
        }
      } catch {
        /* missing/unreadable file is read_file's own error */
      }
    }

    if (state && guard) {
      if (typeof guard.noteReadBefore === "function") {
        const readNote = guard.noteReadBefore(state, rawTarget);
        if (readNote.firstFlag) logGuardEvent(ctx, { kind: "read", sessionID: sid, notice: "reread" });
      }
      if (typeof guard.noteToolCall === "function") {
        const loopNote = guard.noteToolCall(state, toolName, args, thresholds?.stuck);
        if (loopNote.firstFlag) {
          logGuardEvent(ctx, { kind: "loop", sessionID: sid, tool: toolName, count: loopNote.count, keyHash: loopNote.keyHash });
        }
      }
      saveSessionState(ctx, state);
    }

    return allowDecision();
  }

  return allowDecision();
}

function handlePostToolUse(payload, ctx) {
  const { repoRoot, sid, agyPid, leaseLib, guard, fsMod, homeDir } = ctx;
  if (isChildSession(ctx, payload)) return {};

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
  writeHeartbeat(ctx, `post:${toolName || "unknown"}`);

  if (!guard) return {};
  const state = loadSessionState(ctx);
  if (!state) return {};
  const thresholds = loadThresholds(ctx);
  const f = fsMod || fs;

  const failureText = payload && payload.error ? String(payload.error) : "";
  const failed = Boolean(failureText);

  if (AGY_TODO_TOOLS.has(toolName) && typeof guard.noteTodoWrite === "function") {
    const todoNote = guard.noteTodoWrite(state, args);
    if (todoNote.recorded) {
      logGuardEvent(ctx, {
        kind: "todo",
        sessionID: sid,
        count: todoNote.count,
        inProgress: todoNote.inProgress,
        open: todoNote.open,
      });
    }
  } else if (AGY_READ_TOOLS.has(toolName)) {
    if (failed && typeof guard.noteReadAfter === "function") {
      const rangeArgs = {
        offset: args.StartLine != null ? args.StartLine : args.offset,
        limit: args.EndLine != null ? args.EndLine : args.limit,
      };
      const readNote = guard.noteReadAfter(state, rangeArgs, { error: failureText });
      if (readNote.firstFlag) logGuardEvent(ctx, { kind: "read", sessionID: sid, notice: readNote.notice });
    }
  } else if (AGY_EDIT_TOOLS.has(toolName)) {
    if (typeof guard.noteEditAfter === "function") {
      const editNote = guard.noteEditAfter(state, failed);
      if (editNote.firstFlag) logGuardEvent(ctx, { kind: "edit-miss", sessionID: sid, tool: toolName });
    }
    if (!failed) {
      const rawTarget = extractArg(args, PATH_ARG_KEYS).value;
      if (rawTarget) {
        const absTarget = path.resolve(repoRoot, expandHome(rawTarget, homeDir));
        const rel = normalizePosix(path.relative(repoRoot, absTarget));
        if (guard.isCodePath(rel)) {
          state.codeModified = true;
          state.codeModifiedSinceGate = true;
          state.capFinalizing = false;
        }
      }
    }
  } else if (toolName === "run_command") {
    const cmd = extractArg(args, CMD_ARG_KEYS).value;
    // The finalization carve-out is scoped to the single finalize/ship call:
    // once that command returns, clear it so later tools are gated normally.
    if (state.capFinalizing && typeof guard.isAgyFinalizationCommand === "function" && guard.isAgyFinalizationCommand(cmd)) {
      state.capFinalizing = false;
      logGuardEvent(ctx, { kind: "context-cap-finalize-done", sessionID: sid, tool: toolName });
    }
    if (!failed && typeof guard.isVerificationGateCommand === "function" && guard.isVerificationGateCommand(cmd)) {
      state.codeModifiedSinceGate = false;
      state.lastGatePassed = true;
      state.lastGateAt = Date.now();
      state.stopContinuations = 0;
      logGuardEvent(ctx, {
        kind: "gate-pass",
        sessionID: sid,
        gate: typeof guard.gateKey === "function" ? guard.gateKey(cmd) || "verify" : "verify",
      });
    } else if (!failed && typeof guard.isCodeMutationCommand === "function" && guard.isCodeMutationCommand(cmd)) {
      state.codeModified = true;
      state.codeModifiedSinceGate = true;
    }
  } else if (typeof guard.isMaterial === "function" && guard.isMaterial(toolName, args)) {
    if (typeof guard.noteToolCall === "function") {
      guard.noteToolCall(state, toolName, args, thresholds?.stuck);
    }
  }

  if (failed && typeof guard.fundsError === "function" && guard.fundsError(failureText) && !state.fundsPending) {
    const label = payload.modelName ? String(payload.modelName) : null;
    state.fundsPending = true;
    state.fundsNotice = guard.fundsText(label, `tool:${toolName}`);
    logGuardEvent(ctx, {
      kind: "funds",
      sessionID: sid,
      model: label,
      source: `tool:${toolName}`,
    });
  }

  if (typeof guard.noteToolResult === "function") {
    const resNote = guard.noteToolResult(state, toolName, args, !failed, failureText, thresholds?.stuck);
    if (resNote.firstFlag) {
      logGuardEvent(ctx, {
        kind: "failure",
        sessionID: sid,
        tool: toolName,
        count: resNote.count,
        keyHash: resNote.keyHash,
      });
    }
  }

  // Clear fundsPending only if a non-error tool succeeded after recovery, never here on error;
  // check state directory exists check handled inside saveSessionState.
  void f;
  saveSessionState(ctx, state);
  return {};
}

function handlePreInvocation(payload, ctx) {
  const { repoRoot, sid, agyPid, leaseLib, guard, fsMod, env } = ctx;
  if (isChildSession(ctx, payload)) return {};

  if (leaseLib) {
    try {
      leaseLib.touchLease(repoRoot, sid, { pid: agyPid, runtime: "agy" });
    } catch {
      /* best-effort */
    }
  }
  writeHeartbeat(ctx, "pre-invocation");

  if (!guard) return {};
  const state = loadSessionState(ctx);
  if (!state) return {};
  const thresholds = loadThresholds(ctx);
  const f = fsMod || fs;

  const hasInvFields = payload && (payload.invocationNum != null || payload.initialNumSteps != null);
  const turnId = hasInvFields
    ? `inv:${payload.initialNumSteps ?? "x"}:${payload.invocationNum ?? "x"}`
    : `turn:${state.turns + 1}`;
  const tokens = readLatestTranscriptTokens(payload && payload.transcriptPath, f);

  if (tokens && tokens.compacted === true) {
    const isNewCompact = tokens.stepIndex == null || tokens.stepIndex !== state.lastCompactedStep;
    if (isNewCompact) {
      state.lastCompactedStep = tokens.stepIndex;
      state.turns = 0;
      state.band = null;
      state.requestLevel = null;
      state.capWrapUpActive = false;
      state.capWrapUpTurns = 0;
      state.capFinalizing = false;
      state.resumeArmed = false;
      state.resumePending = false;
      state.injectedPersistentKeys = new Set();
      if (typeof guard.clearOneShot === "function") guard.clearOneShot(state);
      logGuardEvent(ctx, {
        kind: "context-compact-reset",
        sessionID: sid,
        stepIndex: tokens.stepIndex,
        tokens: tokens.input,
      });
    }
  }

  const note = guard.noteAssistant(state, { id: turnId, tokens }, thresholds);

  if (note.bandChanged && note.band) {
    logGuardEvent(ctx, { kind: "band", sessionID: sid, band: note.band, turn: note.turns });
  }
  if (note.requestChanged && note.requestLevel) {
    logGuardEvent(ctx, {
      kind: "request",
      sessionID: sid,
      level: note.requestLevel,
      tokens: note.requestTokens,
    });
  }
  if (note.noStateChanged) {
    logGuardEvent(ctx, {
      kind: "no_state",
      sessionID: sid,
      turn: note.turns,
      noStateTurns: note.noStateTurns,
    });
  }

  const activeLevel =
    (guard.shouldWriteContextResume(note.band) && note.band) ||
    (guard.shouldWriteContextResume(note.requestLevel) && note.requestLevel) ||
    (guard.shouldWriteContextResume(state.band) && state.band) ||
    (guard.shouldWriteContextResume(state.requestLevel) && state.requestLevel) ||
    null;

  if (activeLevel && !state.resumeArmed) {
    state.resumePending = true;
    const res = writeAgyContextResume(ctx, state, note.requestTokens);
    if (res && res.written) {
      state.resumeArmed = true;
      state.resumePending = false;
    }
  }

  // Stage 1 / Stage 2 mechanical context cap evaluation (F-170).
  if (typeof guard.evaluateAgyContextCap === "function") {
    const feature = inferActiveFeature(ctx);
    const cap = guard.evaluateAgyContextCap(state, thresholds, {
      env,
      feature,
      newTurn: note.newTurn,
    });
    if (cap.action === "wrap-up" && cap.entered) {
      logGuardEvent(ctx, {
        kind: "context-cap-wrapup",
        sessionID: sid,
        reason: cap.reason,
        tokens: cap.tokens,
        turns: cap.turns,
        wrapUpTokens: cap.wrapUpTokens,
        hardTokens: cap.hardTokens,
        feature: feature || null,
      });
    } else if (cap.action === "terminate") {
      const fb = writeFallbackForFeature(ctx, state, feature, "context-cap");
      if (!state.resumeArmed) {
        const res = writeAgyContextResume(ctx, state, note.requestTokens);
        if (res && res.written) {
          state.resumeArmed = true;
          state.resumePending = false;
        }
      }
      logGuardEvent(ctx, {
        kind: "context-cap-terminate",
        sessionID: sid,
        reason: cap.reason,
        tokens: cap.tokens,
        turns: cap.turns,
        wrapUpTurns: cap.wrapUpTurns,
        hardTokens: cap.hardTokens,
        feature: feature || null,
        checkpointWritten: Boolean(fb && fb.written),
      });
      saveSessionState(ctx, state);
      const userMessage =
        typeof guard.agyCapTerminateMessage === "function"
          ? guard.agyCapTerminateMessage({
              feature,
              reason: cap.reason,
              tokens: cap.tokens,
              hardTokens: cap.hardTokens,
              wrapUpTokens: cap.wrapUpTokens,
              turns: cap.turns,
              wrapUpTurns: cap.wrapUpTurns,
              graceTurns: cap.graceTurns,
              checkpointWritten: Boolean(fb && fb.written),
            })
          : "CONTEXT CAP — token budget exceeded. Run `/compact` or open a fresh session.";
      return {
        injectSteps: [{ errorMessage: { userMessage } }],
        terminationBehavior: "terminate",
      };
    }
  }

  // Delta composition dedupes persistent entries itself; the hash fallback keeps
  // older deployed cores (without composeAgyDeltaGuardText) from re-injecting the
  // same block on every turn.
  const deltaCompose = typeof guard.composeAgyDeltaGuardText === "function";
  const text = deltaCompose
    ? guard.composeAgyDeltaGuardText(state, thresholds, { runtime: "agy" })
    : guard.composeGuardText(state, thresholds, { runtime: "agy" });
  guard.clearOneShot(state);

  const hash = text && typeof guard.shortHash === "function" ? guard.shortHash(text) : text ? "1" : null;
  const shouldInject = deltaCompose ? Boolean(text) : Boolean(text && hash !== state.lastInjectedHash);
  state.lastInjectedHash = hash;
  saveSessionState(ctx, state);

  if (!shouldInject) return {};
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

function isChildSession(ctx, payload) {
  const { repoRoot, sid, agyPid, leaseLib, personaLib, fsMod } = ctx;
  if (personaLib && typeof personaLib.bindingFilePath === "function") {
    if ((fsMod || fs).existsSync(personaLib.bindingFilePath(repoRoot, sid))) return true;
  }
  let rec = null;
  if (leaseLib && typeof leaseLib.readLeases === "function" && typeof leaseLib.isChildLease === "function") {
    try {
      rec = leaseLib.readLeases(repoRoot).find((r) => r.sessionID === sid) || null;
      if (rec && leaseLib.isChildLease(rec)) return true;
    } catch {
      /* ignore */
    }
  }
  const hasExplicitParent = Boolean(
    payload &&
      (payload.parentConversationId ||
        payload.parent_conversation_id ||
        Number(payload.nestingDepth ?? payload.nesting_depth) > 0)
  );
  if (rec && rec.parentChecked === true && !hasExplicitParent) return false;
  const sub = resolveSubagentParent(payload, ctx);
  if (sub && sub.isChild) {
    if (leaseLib && typeof leaseLib.writeLease === "function") {
      try {
        leaseLib.writeLease(repoRoot, sid, {
          pid: agyPid,
          runtime: "agy",
          role: "child",
          parentSessionId: sub.parentSessionId || null,
          parentChecked: true,
        });
      } catch {
        /* best-effort */
      }
    }
    return true;
  }
  if (sub && sub.confirmedPrimary && rec && !rec.parentChecked && leaseLib && typeof leaseLib.writeLease === "function") {
    try {
      leaseLib.writeLease(repoRoot, sid, { pid: agyPid, runtime: "agy", parentChecked: true });
    } catch {
      /* best-effort */
    }
  }
  return false;
}

function handleStop(payload, ctx) {
  const { repoRoot, sid, fsMod, guard, fallback, leaseLib, personaLib, warn, env } = ctx;
  const f = fsMod || fs;
  if (payload && payload.fullyIdle === false) {
    return {};
  }

  if (isChildSession(ctx, payload)) {
    if (leaseLib && typeof leaseLib.clearLease === "function") {
      leaseLib.clearLease(repoRoot, sid);
    }
    if (personaLib && typeof personaLib.clearPersonaBinding === "function") {
      personaLib.clearPersonaBinding(repoRoot, sid, f);
    }
    return {};
  }

  const state = loadSessionState(ctx);
  const thresholds = state ? loadThresholds(ctx) : null;
  const feature = inferActiveFeature(ctx);

  if (state && guard && typeof guard.shouldContinueOnStop === "function") {
    const handoffFile = resolveHandoffPath(ctx, feature);
    const handoffText = readTextSafe(handoffFile, f);
    const runLoop = handoffText ? getRunLoop(ctx) : null;
    const hasResumableCheckpoint =
      runLoop && typeof runLoop.hasResumableCheckpoint === "function"
        ? runLoop.hasResumableCheckpoint(handoffText)
        : false;
    const maxRaw = env && env.AGENT_AGY_STOP_MAX_CONTINUATIONS;
    const maxContinuations = maxRaw != null && maxRaw !== "" ? Number(maxRaw) : undefined;
    const cont = guard.shouldContinueOnStop({
      terminationReason: payload && payload.terminationReason,
      continuationActive: payload && payload.continuationActive,
      fullyIdle: payload && payload.fullyIdle,
      isChild: false,
      codeModified: state.codeModified,
      codeModifiedSinceGate: state.codeModifiedSinceGate,
      hasFeature: Boolean(feature),
      feature,
      hasResumableCheckpoint,
      stopContinuations: state.stopContinuations,
      maxContinuations,
      disabled: env && env.AGENT_AGY_STOP_VERIFY === "0",
      band: typeof guard.pressureBand === "function" ? guard.pressureBand(state, thresholds) : state.band,
    });
    if (cont.continue) {
      state.stopContinuations = (state.stopContinuations || 0) + 1;
      saveSessionState(ctx, state);
      logGuardEvent(ctx, {
        kind: "stop-continue",
        sessionID: sid,
        reason: cont.kind,
        count: state.stopContinuations,
        feature: feature || null,
      });
      return { decision: "continue", reason: cont.reason };
    }
  }

  // 1. Reap orphaned serves (never kills live-owned serves).
  launchDetached(ctx, "scripts/serve.js", ["reap", "--quiet"]);
  const liveOwned = ownedRunningServes(repoRoot, sid, f);
  if (liveOwned.length) {
    const notice = `agy-guard: session ${sid} still owns running serve(s): ${liveOwned.join(", ")} — stop them with \`node scripts/serve.js stop-all\` when finished.`;
    if (typeof warn === "function") warn(notice);
    else process.stderr.write(notice + "\n");
  }

  // 2. Deterministic fallback checkpoint (F-067): never leave a stopped feature
  // without a resumable checkpoint, and clear the heartbeat on observed stop.
  if (fallback && typeof fallback.writeFallbackCheckpoint === "function") {
    if (feature) {
      const stopReason = String(payload?.terminationReason || "stop").toLowerCase();
      writeFallbackForFeature(ctx, state, feature, stopReason);
    }
    try {
      if (typeof fallback.clearHeartbeat === "function") fallback.clearHeartbeat(repoRoot, sid);
    } catch {
      /* best-effort */
    }
  }

  // 3. Delayed context-resume arming: if a budget band was crossed before a
  // checkpoint existed, arm `.agents/context-resume.json` once Stop's
  // checkpoint (model-written or deterministic fallback) is on disk.
  if (
    state &&
    guard &&
    !state.resumeArmed &&
    (state.resumePending ||
      guard.shouldWriteContextResume(state.band) ||
      guard.shouldWriteContextResume(state.requestLevel))
  ) {
    const res = writeAgyContextResume(ctx, state, state.requestTokens);
    if (res && res.written) {
      state.resumeArmed = true;
      state.resumePending = false;
      saveSessionState(ctx, state);
    }
  }

  // 4. Release the active primary lease `.json` on idle Stop (F-170) so ended
  // or idle conversations in the same `agy` process do not block sibling
  // `context-resume` or branch switches; `.state.json` and `.worktree` stay
  // intact so follow-up turns resume seamlessly via `touchLease`.
  releasePrimaryLease(ctx);

  return {};
}

function handleEvent(payload, deps = {}) {
  const data = payload && typeof payload === "object" ? payload : {};
  const fsMod = deps.fs || fs;
  const runSync = deps.spawnSync || spawnSync;
  const env = deps.env || process.env;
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
  const capacity =
    deps.capacity !== undefined
      ? deps.capacity
      : loadHarnessModule(
          repoRoot,
          ["scripts", "qa", "capacity-lib.js"],
          ["..", "..", "..", "..", "scripts", "qa", "capacity-lib.js"]
        );
  const fallback =
    deps.fallback !== undefined
      ? deps.fallback
      : loadHarnessModule(
          repoRoot,
          ["scripts", "qa", "checkpoint-fallback.js"],
          ["..", "..", "..", "..", "scripts", "qa", "checkpoint-fallback.js"]
        );
  const featureResolver =
    deps.featureResolver !== undefined
      ? deps.featureResolver
      : loadHarnessModule(
          repoRoot,
          ["scripts", "qa", "feature-resolver.js"],
          ["..", "..", "..", "..", "scripts", "qa", "feature-resolver.js"]
        );
  const personaLib =
    deps.personaLib !== undefined
      ? deps.personaLib
      : loadHarnessModule(
          repoRoot,
          ["scripts", "qa", "agy-persona-lib.js"],
          ["..", "..", "..", "..", "scripts", "qa", "agy-persona-lib.js"]
        );
  const sid = sanitizeSessionId(data.conversationId);
  const agyPid = typeof deps.findAgyPid === "function" ? deps.findAgyPid() : findAgyPid(process.ppid, fsMod);
  const ctx = {
    repoRoot,
    sid,
    agyPid,
    leaseLib,
    guard,
    capacity,
    fallback,
    featureResolver,
    personaLib,
    runLoop: deps.runLoop,
    checkpoint: deps.checkpoint,
    fsMod,
    runSync,
    spawnDetached: deps.spawnDetached,
    homeDir: deps.homeDir || os.homedir(),
    warn: deps.warn,
    env,
    resolveParentConversation: deps.resolveParentConversation,
  };

  const eventName = String(data.hookEventName || "");
  if (eventName === "SessionStart") return handleSessionStart(data, ctx);
  if (eventName === "PreToolUse") return handlePreToolUse(data, ctx);
  if (eventName === "PostToolUse") return handlePostToolUse(data, ctx);
  if (eventName === "PreInvocation") return handlePreInvocation(data, ctx);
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
  const eventName = String((payload && payload.hookEventName) || "");
  let out;
  try {
    out = handleEvent(payload) || {};
  } catch (err) {
    const detail = err && err.message ? err.message : String(err);
    process.stderr.write(`agy-guard: ${eventName || "hook"} handler failed: ${detail}\n`);
    // A guard crash must not brick every tool call: `agy` fails closed on an
    // unset PreToolUse decision, so emit the explicit allow and surface the error.
    out = eventName === "PreToolUse" ? allowDecision() : {};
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
  stateFilePath,
  readLatestTranscriptTokens,
  resolveSubagentParent,
};
