#!/usr/bin/env node
"use strict";
/*
 * agy-guard — Antigravity CLI (`agy`) lifecycle hook for `agent-harness`.
 *
 * Bridges Antigravity's native hook events (`SessionStart`, `PreToolUse`,
 * `Stop`) onto the target repository's own harness primitives (`lease-lib.js`,
 * `context-guard-core.js`, `capacity-lib.js`, `checkpoint-fallback.js`), so
 * both `opencode` and `agy` enforce the same leases, branch-switch guard,
 * main-checkout guard, WSL2 capacity envelope, oversized state-doc guard,
 * shell hygiene blocks, guard-events telemetry, and fallback checkpoints.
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

/* `agy` parses hook stdout as protojson and requires `decision` on
 * `PreToolUse`; an empty object leaves it unset and the CLI fails closed with
 * an empty reason ("tool call denied by pre-tool hook:"). Every allowed path
 * must return an explicit allow. */
function allowDecision() {
  return { decision: "allow" };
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
      try {
        return require(p);
      } catch {
        /* try next candidate */
      }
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
  const { repoRoot, sid, agyPid, leaseLib, guard, personaLib, fsMod, runSync, env } = ctx;
  const personaRes =
    personaLib && typeof personaLib.resolvePersonaBinding === "function"
      ? personaLib.resolvePersonaBinding(repoRoot, sid, payload, { env, fs: fsMod })
      : { active: false, binding: null };
  const pendingParent =
    !personaRes.active && personaLib && typeof personaLib.inferPendingParent === "function"
      ? personaLib.inferPendingParent(repoRoot, sid, agyPid, leaseLib, fsMod)
      : null;
  const isChild = personaRes.active || Boolean(pendingParent);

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
            parentSessionId: (personaRes.binding && personaRes.binding.parentSessionId) || pendingParent || null,
            persona: (personaRes.binding && personaRes.binding.persona) || null,
            grantId: (personaRes.binding && personaRes.binding.grantId) || null,
          }
        : { pid: agyPid, runtime: "agy" };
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
  }

  const sections = [];
  const orientOut = runNodeScript(repoRoot, "scripts/orient.js", ["--brief"], runSync, 8000);
  if (orientOut) {
    sections.push(orientOut);
    logGuardEvent(ctx, { kind: "orient", sessionID: sid, bytes: orientOut.length });
  }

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
  const { repoRoot, sid, agyPid, leaseLib, guard, capacity, personaLib, fsMod, runSync, homeDir, env } = ctx;
  const personaRes =
    personaLib && typeof personaLib.resolvePersonaBinding === "function"
      ? personaLib.resolvePersonaBinding(repoRoot, sid, payload, { env, fs: fsMod })
      : { active: false, binding: null };
  const binding = personaRes && personaRes.active ? personaRes.binding || { invalidGrant: true } : null;

  if (leaseLib) {
    try {
      const leaseMeta = binding && !binding.invalidGrant
        ? {
            pid: agyPid,
            runtime: "agy",
            role: "child",
            parentSessionId: binding.parentSessionId || null,
            persona: binding.persona || null,
            grantId: binding.grantId || null,
          }
        : { pid: agyPid, runtime: "agy" };
      leaseLib.touchLease(repoRoot, sid, leaseMeta);
      if (binding && !binding.invalidGrant) {
        const cur = leaseLib.readLeases(repoRoot).find((r) => r.sessionID === sid);
        if (cur && (!cur.role || !cur.persona || (!cur.parentSessionId && binding.parentSessionId))) {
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
        ? String(args.CommandLine || args.command || "")
        : String(args.Path || args.path || args.filePath || args.file_path || "");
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

  if (toolName === "run_command") {
    const cmd = String(args.CommandLine || args.command || "");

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

    // 4. Main-checkout code mutation guard.
    if (guard && isOnMainCheckout(repoRoot, guard, fsMod, runSync) && guard.isCodeMutationCommand(cmd)) {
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

    return allowDecision();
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
          const feature = inferActiveFeature(ctx);
          logGuardEvent(ctx, { kind: "main-edit", sessionID: sid, tool: toolName, target: rel });
          return {
            decision: "deny",
            reason: guard.mainEditText("edit", rel, feature, { runtime: "agy" }),
          };
        }
      }
    }
    return allowDecision();
  }

  if (toolName === "read_file") {
    const rawTarget = String(args.Path || args.path || args.filePath || args.file_path || "");
    if (isCredentialPath(rawTarget, homeDir)) {
      return {
        decision: "deny",
        reason: `HARNESS GUARD — reading credential path \`${rawTarget}\` is blocked by policy.`,
      };
    }
    // Oversized `.agents/**` state-doc pre-read guard (F-059).
    if (rawTarget && guard && typeof guard.stateDocPath === "function") {
      try {
        const f = fsMod || fs;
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
            logGuardEvent(ctx, { kind: "tool-block", sessionID: sid, tool: "read_file", stateDoc: true });
            return { decision: "deny", reason: msg };
          }
        }
      } catch {
        /* missing/unreadable file is read_file's own error */
      }
    }
    return allowDecision();
  }

  return allowDecision();
}

function isChildSession(ctx) {
  const { repoRoot, sid, leaseLib, personaLib, fsMod } = ctx;
  if (personaLib && typeof personaLib.bindingFilePath === "function") {
    if ((fsMod || fs).existsSync(personaLib.bindingFilePath(repoRoot, sid))) return true;
  }
  if (leaseLib && typeof leaseLib.readLeases === "function" && typeof leaseLib.isChildLease === "function") {
    try {
      const rec = leaseLib.readLeases(repoRoot).find((r) => r.sessionID === sid);
      if (rec && leaseLib.isChildLease(rec)) return true;
    } catch {
      /* ignore */
    }
  }
  return false;
}

function handleStop(payload, ctx) {
  const { repoRoot, sid, fsMod, fallback, featureResolver, leaseLib, personaLib, warn } = ctx;
  if (payload && (payload.fullyIdle === false || payload.continuationActive === true)) {
    return {};
  }

  if (isChildSession(ctx)) {
    if (leaseLib && typeof leaseLib.clearLease === "function") {
      leaseLib.clearLease(repoRoot, sid);
    }
    if (personaLib && typeof personaLib.clearPersonaBinding === "function") {
      personaLib.clearPersonaBinding(repoRoot, sid, fsMod);
    }
    return {};
  }

  // 1. Reap orphaned serves (never kills live-owned serves).
  launchDetached(ctx, "scripts/serve.js", ["reap", "--quiet"]);
  const liveOwned = ownedRunningServes(repoRoot, sid, fsMod);
  if (liveOwned.length) {
    const notice = `agy-guard: session ${sid} still owns running serve(s): ${liveOwned.join(", ")} — stop them with \`node scripts/serve.js stop-all\` when finished.`;
    if (typeof warn === "function") warn(notice);
    else process.stderr.write(notice + "\n");
  }

  // 2. Deterministic fallback checkpoint (F-067): never leave a stopped feature
  // without a resumable checkpoint, and clear the heartbeat on observed stop.
  if (fallback && typeof fallback.writeFallbackCheckpoint === "function") {
    const feature = inferActiveFeature(ctx);
    if (feature) {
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
        const stopReason = String(payload?.terminationReason || "stop").toLowerCase();
        const result = fallback.writeFallbackCheckpoint({
          root: repoRoot,
          feature,
          handoffPath,
          sessionID: sid,
          stopReason,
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
      } catch {
        /* best-effort */
      }
    }
    try {
      if (typeof fallback.clearHeartbeat === "function") fallback.clearHeartbeat(repoRoot, sid);
    } catch {
      /* best-effort */
    }
  }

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
    fsMod,
    runSync,
    spawnDetached: deps.spawnDetached,
    homeDir: deps.homeDir || os.homedir(),
    warn: deps.warn,
    env,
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
};
