#!/usr/bin/env node
"use strict";
/*
 * agy-persona-lib — Antigravity CLI (`agy`) persona grant, write-ACL,
 * parallel-disjointness, capacity-concurrency, and dispatch-log engine (F-089).
 *
 * Single source of truth for persona contracts remains `.opencode/agents/*.md`
 * parsed via `dispatch-persona.js`. This module bridges those contracts to
 * `run_workflow` (`persona_dispatch.py`, `feature_pipeline.py`) and `agy-guard.js`
 * with zero edits to OpenCode files and zero cross-CLI prefix tax.
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");

const dispatchPersona = require("./dispatch-persona.js");
const dispatchLog = require("./dispatch-log.js");
const capacityLib = require("./capacity-lib.js");
const leaseLib = require("./lease-lib.js");

const DISPATCH_GRANT_ID_RE = /^[a-z0-9][a-z0-9_-]{0,23}-[0-9a-f]{12}$/;
const GRANT_TAG_RE =
  /^\s*(?:<USER_REQUEST>\s*)?\[HARNESS_PERSONA_GRANT:([a-z0-9][a-z0-9_-]{0,23}-[0-9a-f]{12})\][ \t]*(?:<\/USER_REQUEST>[ \t]*)?(?:\r?\n|$)/;
const VALID_GRANT_ID_RE = /^[A-Za-z0-9._-]+$/;
const TRANSCRIPT_HEAD_BYTES = 262144;
const DEFAULT_GRANT_TTL_MS = 2 * 60 * 60 * 1000;
const ALWAYS_DENIED_WRITES = [".serve/**", ".harness.json", "opencode.json", ".opencode/**"];

const FINISH_SCHEMA = {
  type: "object",
  properties: {
    result: { type: "string" },
    files_changed: { type: "array", items: { type: "string" } },
    evidence: { type: "array", items: { type: "string" } },
    deferred_risks: { type: "array", items: { type: "string" } },
  },
  required: ["result", "files_changed", "evidence", "deferred_risks"],
  additionalProperties: false,
};

function isValidGrantId(grantId) {
  return VALID_GRANT_ID_RE.test(String(grantId || ""));
}

function grantsDir(root) {
  return path.join(root, ".serve", "sessions", "grants");
}

function grantFilePath(root, grantId) {
  const id = String(grantId || "").trim();
  if (!isValidGrantId(id)) return null;
  return path.join(grantsDir(root), `${id}.json`);
}

function bindingFilePath(root, sid) {
  const clean = String(sid || "").trim().replace(/[^A-Za-z0-9._-]/g, "_");
  return path.join(root, ".serve", "sessions", `${clean}.persona.json`);
}

function generateGrantId(persona) {
  const slug =
    String(persona || "persona")
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, "-")
      .replace(/^[^a-z0-9]+/, "")
      .slice(0, 24) || "persona";
  return `${slug}-${crypto.randomBytes(6).toString("hex")}`;
}

function isGrantExpired(grant, now) {
  if (!grant || typeof grant.createdAt !== "number") return true;
  const ttl = typeof grant.ttlMs === "number" && grant.ttlMs > 0 ? grant.ttlMs : DEFAULT_GRANT_TTL_MS;
  return (now || Date.now()) - grant.createdAt >= ttl;
}

function writeGrant(root, grant, fsMod) {
  const f = fsMod || fs;
  const id = grant && grant.grantId ? String(grant.grantId).trim() : generateGrantId(grant && grant.persona);
  const file = grantFilePath(root, id);
  if (!file) throw new Error(`invalid grantId: ${id}`);
  const rec = {
    createdAt: Date.now(),
    ttlMs: DEFAULT_GRANT_TTL_MS,
    ...grant,
    grantId: id,
  };
  f.mkdirSync(path.dirname(file), { recursive: true });
  f.writeFileSync(file, JSON.stringify(rec, null, 2), "utf8");
  return rec;
}

function readGrant(root, grantId, opts = {}) {
  const f = opts.fs || fs;
  const file = grantFilePath(root, grantId);
  if (!file || !f.existsSync(file)) return null;
  try {
    const rec = JSON.parse(f.readFileSync(file, "utf8"));
    if (isGrantExpired(rec, opts.now)) return null;
    return rec;
  } catch {
    return null;
  }
}

function removeGrant(root, grantId, fsMod) {
  const f = fsMod || fs;
  const id = String(grantId || "").trim();
  const file = grantFilePath(root, id);
  if (file) {
    try {
      f.rmSync(file, { force: true });
    } catch {
      /* best-effort */
    }
  }
  const sessDir = leaseLib.leaseDir(root);
  if (!f.existsSync(sessDir)) return;
  try {
    for (const name of f.readdirSync(sessDir)) {
      if (!name.endsWith(".persona.json")) continue;
      const p = path.join(sessDir, name);
      try {
        const b = JSON.parse(f.readFileSync(p, "utf8"));
        if (b && b.grantId === id) {
          const sid = name.slice(0, -".persona.json".length);
          f.rmSync(p, { force: true });
          f.rmSync(path.join(sessDir, `${sid}.json`), { force: true });
          f.rmSync(path.join(sessDir, `${sid}.worktree`), { force: true });
        }
      } catch {
        /* ignore malformed binding */
      }
    }
  } catch {
    /* ignore */
  }
}

function activeGrants(root, opts = {}) {
  const f = opts.fs || fs;
  const dir = grantsDir(root);
  if (!f.existsSync(dir)) return [];
  const now = opts.now || Date.now();
  const out = [];
  for (const name of f.readdirSync(dir)) {
    if (!name.endsWith(".json")) continue;
    const p = path.join(dir, name);
    try {
      const rec = JSON.parse(f.readFileSync(p, "utf8"));
      if (isGrantExpired(rec, now)) {
        f.rmSync(p, { force: true });
        continue;
      }
      if (opts.parentSessionId && rec.parentSessionId !== opts.parentSessionId) continue;
      if (opts.pid != null && rec.parentPid !== opts.pid) continue;
      out.push(rec);
    } catch {
      /* ignore malformed grant */
    }
  }
  return out;
}

function matchGrantTag(text) {
  if (typeof text !== "string" || !text) return null;
  const m = text.match(GRANT_TAG_RE);
  return m ? m[1] : null;
}

function isInitialUserEntry(entry) {
  if (!entry || typeof entry !== "object") return false;
  if (typeof entry.type === "string") {
    if (entry.type !== "USER_INPUT") return false;
    if (typeof entry.source === "string" && (entry.source === "MODEL" || entry.source === "SYSTEM_SDK")) {
      return false;
    }
    return true;
  }
  return entry.role === "user";
}

function isNonInitialActivityEntry(entry) {
  if (!entry || typeof entry !== "object") return false;
  if (entry.source === "MODEL") return true;
  if (
    entry.type === "PLANNER_RESPONSE" ||
    entry.type === "GENERIC" ||
    entry.type === "TOOL_RESULT" ||
    entry.type === "TOOL_CALL"
  ) {
    return true;
  }
  return entry.role === "assistant" || entry.role === "tool";
}

function readTranscriptInitialPrompt(transcriptPath, fsMod) {
  const f = fsMod || fs;
  if (!transcriptPath || !f.existsSync(transcriptPath)) {
    return { found: false, text: "", sawActivity: false };
  }
  let raw = "";
  try {
    const fd = f.openSync(transcriptPath, "r");
    try {
      const buf = Buffer.alloc(TRANSCRIPT_HEAD_BYTES);
      const bytes = f.readSync(fd, buf, 0, buf.length, 0);
      raw = buf.slice(0, bytes).toString("utf8");
    } finally {
      f.closeSync(fd);
    }
  } catch {
    return { found: false, text: "", sawActivity: false };
  }
  let sawActivity = false;
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let entry;
    try {
      entry = JSON.parse(trimmed);
    } catch {
      continue;
    }
    if (isInitialUserEntry(entry)) {
      return {
        found: true,
        text: typeof entry.content === "string" ? entry.content : "",
        sawActivity,
      };
    }
    if (isNonInitialActivityEntry(entry)) {
      sawActivity = true;
      break;
    }
  }
  return { found: false, text: "", sawActivity };
}

function extractGrantId(payload, env, fsMod) {
  const e = env || process.env;
  if (e && isValidGrantId(e.HARNESS_PERSONA_GRANT)) {
    return String(e.HARNESS_PERSONA_GRANT).trim();
  }
  const transcriptPath = payload && typeof payload.transcriptPath === "string" ? payload.transcriptPath : "";
  if (transcriptPath) {
    const initial = readTranscriptInitialPrompt(transcriptPath, fsMod);
    if (initial.found) {
      return matchGrantTag(initial.text);
    }
    if (initial.sawActivity) {
      return null;
    }
  }
  const lastInput = payload && typeof payload.lastUserInput === "string" ? payload.lastUserInput : "";
  return matchGrantTag(lastInput);
}

function resolvePersonaBinding(root, sid, payload, opts = {}) {
  const f = opts.fs || fs;
  const bPath = bindingFilePath(root, sid);
  if (f.existsSync(bPath)) {
    try {
      const existing = JSON.parse(f.readFileSync(bPath, "utf8"));
      if (existing && existing.persona && !isGrantExpired(existing, opts.now)) {
        return { active: true, binding: existing };
      }
      return {
        active: true,
        invalidGrant: true,
        grantId: existing && existing.grantId,
        reason: "expired persona binding",
      };
    } catch {
      return { active: true, invalidGrant: true, grantId: null, reason: "corrupt persona binding" };
    }
  }

  const grantId = extractGrantId(payload, opts.env, f);
  if (!grantId) return { active: false, binding: null };

  const grant = readGrant(root, grantId, { fs: f, now: opts.now });
  if (!grant) {
    return {
      active: true,
      invalidGrant: true,
      grantId,
      reason: `expired or unknown persona grant "${grantId}"`,
    };
  }

  const binding = {
    ...grant,
    sessionID: sid,
    boundAt: opts.now || Date.now(),
  };
  try {
    f.mkdirSync(path.dirname(bPath), { recursive: true });
    f.writeFileSync(bPath, JSON.stringify(binding, null, 2), "utf8");
  } catch {
    /* best-effort persistence; still return binding */
  }
  return { active: true, binding };
}

function clearPersonaBinding(root, sid, fsMod) {
  const f = fsMod || fs;
  try {
    f.rmSync(bindingFilePath(root, sid), { force: true });
  } catch {
    /* best-effort */
  }
}

function inferPendingParent(root, sid, agyPid, leaseMod, fsMod) {
  const ll = leaseMod || leaseLib;
  const grants = activeGrants(root, { fs: fsMod });
  if (!grants.length) return null;
  const liveParents = new Map();
  for (const rec of ll.readLeases(root)) {
    if (ll.isChildLease(rec)) continue;
    if (ll.leaseStatus(rec).live) liveParents.set(rec.sessionID, rec);
  }
  for (const g of grants) {
    if (!g.parentSessionId || g.parentSessionId === sid) continue;
    const parentLease = liveParents.get(g.parentSessionId);
    if (!parentLease) continue;
    if (!agyPid || parentLease.pid === agyPid || g.parentPid === agyPid) {
      return g.parentSessionId;
    }
  }
  return null;
}

function expandHome(p, homeDir) {
  const s = String(p || "").trim();
  if (!s) return "";
  const home = homeDir || os.homedir();
  if (s === "~") return home;
  if (s.startsWith("~/") || s.startsWith("~\\")) return path.join(home, s.slice(2));
  return s;
}

function checkPersonaToolAccess(binding, toolName, targetOrCmd, ctx = {}) {
  if (!binding || binding.invalidGrant) {
    return {
      allow: false,
      code: "invalid-grant",
      reason:
        "HARNESS PERSONA GUARD — persona grant is missing or expired; refusing tool execution.",
    };
  }
  const tool = String(toolName || "").toLowerCase();
  const persona = binding.persona || "unknown";

  if (tool === "run_command") {
    const allowShell =
      binding.allowShell !== undefined
        ? Boolean(binding.allowShell)
        : dispatchPersona.decide(binding.permissions, "shell", "*") === "allow";
    if (!allowShell) {
      return {
        allow: false,
        code: "shell-denied",
        target: String(targetOrCmd || "").slice(0, 80),
        reason: `HARNESS PERSONA GUARD — persona \`${persona}\` is shell-denied by .opencode/agents/${persona}.md.`,
      };
    }
    return { allow: true };
  }

  if (tool === "edit_file" || tool === "write_file") {
    const rawTarget = String(targetOrCmd || "");
    const worktree = path.resolve(binding.worktree || ctx.repoRoot || ".");
    const absTarget = path.resolve(ctx.repoRoot || worktree, expandHome(rawTarget, ctx.homeDir));
    const relRaw = path.relative(worktree, absTarget).replace(/\\/g, "/");
    if (!relRaw || relRaw === "." || relRaw.startsWith("..") || path.isAbsolute(relRaw)) {
      return {
        allow: false,
        code: "outside-worktree",
        target: rawTarget,
        reason: `HARNESS PERSONA GUARD — persona \`${persona}\` may not edit \`${rawTarget}\` (outside assigned worktree \`${worktree}\`).`,
      };
    }

    if (ALWAYS_DENIED_WRITES.some((g) => dispatchPersona.globToRegExp(g).test(relRaw))) {
      return {
        allow: false,
        code: "protected-path",
        target: relRaw,
        reason: `HARNESS PERSONA GUARD — persona \`${persona}\` may not edit protected harness/session path \`${relRaw}\`.`,
      };
    }

    const contract = { permissions: binding.permissions || [], writes: binding.writes || [] };
    if (!dispatchPersona.canEditPath(contract, relRaw)) {
      const allowed = contract.writes.length ? contract.writes.join(", ") : "(read-only)";
      return {
        allow: false,
        code: "write-scope",
        target: relRaw,
        reason: `HARNESS PERSONA GUARD — persona \`${persona}\` may not edit \`${relRaw}\` (allowed: ${allowed}).`,
      };
    }

    if (Array.isArray(binding.owned) && binding.owned.length > 0) {
      const ownedGlobs = binding.owned.filter(dispatchPersona.isPathGlob);
      if (
        ownedGlobs.length > 0 &&
        !ownedGlobs.some((g) => dispatchPersona.globToRegExp(dispatchPersona.normalizeWriteGlob(g)).test(relRaw))
      ) {
        return {
          allow: false,
          code: "not-owned",
          target: relRaw,
          reason: `HARNESS PERSONA GUARD — persona \`${persona}\` may not edit \`${relRaw}\` (owned files: ${binding.owned.join(", ")}).`,
        };
      }
    }
    return { allow: true };
  }

  return { allow: true };
}

function segmentOverlap(a, b) {
  if (a === b || a === "*" || b === "*") return true;
  const aWild = /[*?]/.test(a);
  const bWild = /[*?]/.test(b);
  if (!aWild && !bWild) return a === b;
  if (!aWild) return dispatchPersona.globToRegExp(b).test(a);
  if (!bWild) return dispatchPersona.globToRegExp(a).test(b);
  const prefixA = a.split(/[*?]/)[0];
  const prefixB = b.split(/[*?]/)[0];
  const minPrefix = Math.min(prefixA.length, prefixB.length);
  if (minPrefix > 0 && prefixA.slice(0, minPrefix) !== prefixB.slice(0, minPrefix)) return false;
  return true;
}

function globsOverlap(globA, globB) {
  const segA = dispatchPersona.normalizeWriteGlob(globA).split("/").filter(Boolean);
  const segB = dispatchPersona.normalizeWriteGlob(globB).split("/").filter(Boolean);
  const memo = new Map();
  function match(i, j) {
    const key = `${i}:${j}`;
    if (memo.has(key)) return memo.get(key);
    let res = false;
    if (i === segA.length && j === segB.length) res = true;
    else if (segA[i] === "**") res = match(i + 1, j) || (j < segB.length && match(i, j + 1));
    else if (segB[j] === "**") res = match(i, j + 1) || (i < segA.length && match(i + 1, j));
    else if (i < segA.length && j < segB.length) res = segmentOverlap(segA[i], segB[j]) && match(i + 1, j + 1);
    memo.set(key, res);
    return res;
  }
  return match(0, 0);
}

function effectiveWriteGlobs(dispatch) {
  if (!dispatch) return [];
  if (dispatch.canWrite === false) return [];
  const writes = Array.isArray(dispatch.writes) ? dispatch.writes : [];
  if (writes.length === 0) return [];
  const owned = (Array.isArray(dispatch.owned) ? dispatch.owned : []).filter(dispatchPersona.isPathGlob);
  if (owned.length > 0) return owned.map(dispatchPersona.normalizeWriteGlob);
  const globs = writes.filter(dispatchPersona.isPathGlob);
  if (globs.length > 0) return globs.map(dispatchPersona.normalizeWriteGlob);
  return ["**"];
}

function checkDisjointDispatches(dispatches) {
  const list = Array.isArray(dispatches) ? dispatches : [];
  const conflicts = [];
  for (let i = 0; i < list.length; i++) {
    const a = list[i];
    const ga = effectiveWriteGlobs(a);
    if (!ga.length) continue;
    for (let j = i + 1; j < list.length; j++) {
      const b = list[j];
      const gb = effectiveWriteGlobs(b);
      if (!gb.length) continue;
      for (const pa of ga) {
        for (const pb of gb) {
          if (globsOverlap(pa, pb)) {
            conflicts.push({
              a: a.persona || `#${i}`,
              b: b.persona || `#${j}`,
              globA: pa,
              globB: pb,
            });
          }
        }
      }
    }
  }
  return { ok: conflicts.length === 0, conflicts };
}

function recommendedConcurrency(root, requested) {
  const sample = capacityLib.sample(root);
  const ev = capacityLib.evaluate(sample);
  const env = sample.envelope || capacityLib.DEFAULT_ENVELOPE;
  const req = Math.max(1, Math.min(Number(requested) || 2, 4));
  const freeMb = sample.mem ? sample.mem.available : null;
  const swapUsedPct = sample.mem ? sample.mem.swapUsedPct : 0;
  const memPressure = sample.psi && sample.psi.mem ? sample.psi.mem.some10 : null;

  let maxParallel = req;
  if (
    !ev.ok ||
    (freeMb != null && freeMb < env.minAvailableMemMb * 1.5) ||
    swapUsedPct >= env.maxSwapUsedPct ||
    (memPressure != null && memPressure >= env.maxMemPressureAvg10)
  ) {
    maxParallel = 1;
  } else if (freeMb != null && freeMb < 2560) {
    maxParallel = Math.min(req, 2);
  }
  return { maxParallel, ok: ev.ok, reasons: ev.reasons, warnings: ev.warnings, freeMb, swapUsedPct };
}

function recordDispatchLog(root, entry, fsMod) {
  const f = fsMod || fs;
  const feature = entry.feature ? String(entry.feature).toUpperCase() : "";
  const rel = entry.handoffPath || (feature ? path.join(".agents", "handoffs", `${feature}.md`) : null);
  if (!rel) throw new Error("recordDispatchLog requires feature or handoffPath");
  const abs = path.resolve(root, rel);
  f.mkdirSync(path.dirname(abs), { recursive: true });

  const today = new Date().toISOString().slice(0, 10);
  const baseSrc = f.existsSync(abs)
    ? f.readFileSync(abs, "utf8")
    : `# ${feature || "Session"} — Handoff\n\nDate: ${today}\n\n## Value shipped\n\n- (in progress)\n`;

  const existing = dispatchLog
    .parseEntries(baseSrc)
    .filter((r) => !(r.persona === "none" && /direct \(T0\/T1/i.test(r.status)));
  const rows = [
    ...existing,
    {
      persona: String(entry.persona || "?").trim(),
      model: String(entry.model || "inherit").trim(),
      status: String(entry.status || "completed").trim(),
    },
  ];
  const next = dispatchLog.replaceBlock(baseSrc, dispatchLog.renderBlock(rows));
  f.writeFileSync(abs, next, "utf8");
  return { file: abs, entries: rows };
}

function parseCliArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next != null && !next.startsWith("--")) {
        out[key] = next;
        i++;
      } else {
        out[key] = true;
      }
    } else {
      out._.push(a);
    }
  }
  return out;
}

function main() {
  const argv = process.argv.slice(2);
  const cmd = argv[0];
  const args = parseCliArgs(argv.slice(1));
  const root = path.resolve(String(args.root || process.cwd()));

  if (cmd === "prepare") {
    const files = args.files ? String(args.files).split(",").map((s) => s.trim()).filter(Boolean) : [];
    const contracts = args.contracts ? JSON.parse(String(args.contracts)) : [];
    const outOfScope = args["out-of-scope"] ? JSON.parse(String(args["out-of-scope"])) : [];
    const pf = dispatchPersona.preflight({
      root,
      persona: args.persona,
      objective: args.objective,
      files,
      runtime: "agy",
    });
    if (!pf.ok) {
      const res = { ok: false, errors: pf.errors, warnings: pf.warnings };
      console.log(JSON.stringify(res, null, 2));
      process.exit(1);
    }
    const agyModel = String(args.model || dispatchPersona.agyModelForPersona(args.persona, { files }));
    const allowShell = dispatchPersona.decide(pf.persona.permissions, "shell", "*") === "allow";
    const canWrite = dispatchPersona.canWriteAnywhere(pf.persona) && pf.persona.writes.length > 0;
    const grant = writeGrant(root, {
      persona: args.persona,
      feature: args.feature || null,
      worktree: root,
      parentSessionId: args.parent ? `agy_${String(args.parent).replace(/[^A-Za-z0-9._-]/g, "_")}` : null,
      parentPid: args["parent-pid"] ? Number(args["parent-pid"]) : null,
      writes: pf.persona.writes,
      owned: files,
      permissions: pf.persona.permissions,
      allowShell,
      canWrite,
      model: agyModel,
    });
    const featureSlug = args.feature ? String(args.feature).toLowerCase() : "";
    const defaultDone = allowShell
      ? undefined
      : "Return ONLY your findings/artifact via finish; do not run shell commands (shell is denied for this persona).";
    const built = dispatchPersona.buildPrompt({
      persona: args.persona,
      objective: args.objective,
      root,
      description: pf.persona.description,
      writes: pf.persona.writes,
      owned: files,
      contracts: contracts.length
        ? contracts
        : featureSlug
          ? [`.agents/features/${featureSlug}/plan.md (owned/consumes), intent.md (acceptance)`]
          : [],
      outOfScope,
      done: args.done || defaultDone,
      runtime: "agy",
      structuredFinish: true,
      grantId: grant.grantId,
    });
    console.log(
      JSON.stringify(
        {
          ok: true,
          grantId: grant.grantId,
          persona: args.persona,
          model: agyModel,
          writes: pf.persona.writes,
          owned: files,
          allowShell,
          canWrite,
          promptHash: built.hash,
          prompt: built.prompt,
          schema: FINISH_SCHEMA,
          warnings: pf.warnings,
        },
        null,
        2
      )
    );
    return;
  }

  if (cmd === "cleanup") {
    if (!args.grant) {
      console.error("cleanup: --grant <id> required");
      process.exit(2);
    }
    removeGrant(root, String(args.grant));
    console.log(JSON.stringify({ ok: true, grantId: String(args.grant) }));
    return;
  }

  if (cmd === "concurrency") {
    const res = recommendedConcurrency(root, args.requested);
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  if (cmd === "check-disjoint") {
    const raw = args.spec ? String(args.spec) : fs.readFileSync(0, "utf8");
    const dispatches = JSON.parse(raw || "[]");
    const enriched = dispatches.map((d) => {
      const pf = dispatchPersona.preflight({ root, persona: d.persona, objective: d.objective || "inspect", runtime: "agy" });
      const p = pf.persona || {};
      return {
        persona: d.persona,
        owned: d.files || d.owned || [],
        writes: p.writes || [],
        canWrite: p.writes ? dispatchPersona.canWriteAnywhere(p) && p.writes.length > 0 : false,
      };
    });
    const res = checkDisjointDispatches(enriched);
    console.log(JSON.stringify(res, null, 2));
    process.exit(res.ok ? 0 : 1);
  }

  if (cmd === "record-dispatch") {
    const res = recordDispatchLog(root, {
      feature: args.feature,
      handoffPath: args.handoff,
      persona: args.persona,
      model: args.model,
      status: args.status,
    });
    console.log(JSON.stringify({ ok: true, file: res.file, count: res.entries.length }));
    return;
  }

  console.error("usage: agy-persona-lib.js <prepare|cleanup|concurrency|check-disjoint|record-dispatch> ...");
  process.exit(2);
}

module.exports = {
  DISPATCH_GRANT_ID_RE,
  GRANT_TAG_RE,
  DEFAULT_GRANT_TTL_MS,
  ALWAYS_DENIED_WRITES,
  FINISH_SCHEMA,
  isValidGrantId,
  grantsDir,
  grantFilePath,
  bindingFilePath,
  writeGrant,
  readGrant,
  removeGrant,
  activeGrants,
  matchGrantTag,
  readTranscriptInitialPrompt,
  extractGrantId,
  resolvePersonaBinding,
  clearPersonaBinding,
  inferPendingParent,
  checkPersonaToolAccess,
  globsOverlap,
  checkDisjointDispatches,
  recommendedConcurrency,
  recordDispatchLog,
};

if (require.main === module) main();
