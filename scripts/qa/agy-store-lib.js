#!/usr/bin/env node
"use strict";
/*
 * agy-store-lib — Antigravity CLI (`agy`) session & transcript store reader.
 *
 * Reads `~/.gemini/antigravity-cli/conversation_summaries.db` and
 * `brain/<conversation_id>/.system_generated/logs/transcript.jsonl` into the
 * normalized `provider-stats/1` schema so `provider-stats.js`,
 * `session-recon.js`, `agent-report.js`, and `heal.js` measure both OpenCode
 * and `agy` sessions uniformly without fabricating unpopulated fields.
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const CG = require("./context-guard-core.js");
const storeLib = require("./store-lib.js");

const DEFAULT_AGY_REL = path.join(".gemini", "antigravity-cli");
const GRANT_TAG_RE =
  /^\s*(?:<USER_REQUEST>\s*)?\[HARNESS_PERSONA_GRANT:([a-z0-9][a-z0-9_-]{0,23}-[0-9a-f]{12})\][ \t]*(?:<\/USER_REQUEST>[ \t]*)?(?:\r?\n|$)/;
const AGY_EXEMPT_TOOLS = new Set(["update_steps", "task_boundary", "notify_user"]);
const HOOK_DENY_RE = /denied by pre-tool hook|pre-tool hook:|agy-guard|persona grant/i;

function num(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

function normalizeRoot(p) {
  return String(p || "").replace(/\\/g, "/").replace(/\/+$/, "");
}

function resolveAgyRoot(opts = {}) {
  const env = opts.env || process.env;
  if (opts.agyRoot) return opts.agyRoot;
  if (env.AGY_DATA_DIR) return env.AGY_DATA_DIR;
  const home = (opts.homedir || os.homedir)();
  return path.join(home, DEFAULT_AGY_REL);
}

function resolveAgyDbPath(opts = {}) {
  const env = opts.env || process.env;
  if (opts.agyDbPath) return opts.agyDbPath;
  if (env.AGY_DB) return env.AGY_DB;
  return path.join(resolveAgyRoot(opts), "conversation_summaries.db");
}

function resolveBrainDir(opts = {}) {
  if (opts.brainDir) return opts.brainDir;
  return path.join(resolveAgyRoot(opts), "brain");
}

function transcriptPathFor(brainDir, conversationId, exists = fs.existsSync) {
  if (!brainDir || !conversationId) return null;
  const id = rawConversationId(conversationId);
  if (!id) return null;
  const nested = path.join(brainDir, id, ".system_generated", "logs", "transcript.jsonl");
  if (exists(nested)) return nested;
  const flat = path.join(brainDir, id, "transcript.jsonl");
  if (exists(flat)) return flat;
  return null;
}

function noAgyEngineError(dbPath) {
  return new Error(
    `agy store unreachable: no SQLite engine available for ${dbPath}. ` +
      "Install Node (>= 22.5, bundles node:sqlite) or put `sqlite3` on PATH. Set AGY_DB / AGY_DATA_DIR to override."
  );
}

function makeAgyQuery(dbPath, opts = {}) {
  const engines = opts.engines || [storeLib.queryNodeSqlite, storeLib.querySqlite3Cli];
  return function query(sql) {
    for (const engine of engines) {
      const rows = engine(dbPath, sql, opts);
      if (rows !== undefined) return rows;
    }
    throw noAgyEngineError(dbPath);
  };
}

function rawConversationId(raw) {
  const s = String(raw || "").trim();
  if (!s) return "";
  return s.replace(/^agy[:_]/i, "");
}

function normalizeAgySessionId(raw) {
  const id = rawConversationId(raw);
  return id ? `agy:${id}` : null;
}

function parseAgyTimestamp(value) {
  if (value == null || value === "") return null;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  let s = String(value).trim();
  if (!s) return null;
  if (/^\d+$/.test(s)) {
    const n = Number(s);
    return Number.isFinite(n) ? n : null;
  }
  // Go SQLite datetime strings look like "2026-11-29 19:09:42.168430343+00:00"
  s = s.replace(/^(\d{4}-\d{2}-\d{2})\s+(\d{2}:\d{2}:\d{2})/, "$1T$2");
  s = s.replace(/(\.\d{3})\d+/, "$1");
  const ms = Date.parse(s);
  return Number.isFinite(ms) ? ms : null;
}

function parseWorkspaceUriItem(item) {
  let s = String(item || "").trim();
  if (!s) return "";
  if (/^file:\/\//i.test(s)) {
    s = s.replace(/^file:\/\//i, "");
    try {
      s = decodeURIComponent(s);
    } catch (_) {
      /* keep undecoded string */
    }
    if (/^\/[A-Za-z]:\//.test(s)) s = s.slice(1);
  }
  return normalizeRoot(s);
}

function parseWorkspaceUris(raw) {
  if (!raw) return [];
  if (Array.isArray(raw)) return raw.map(parseWorkspaceUriItem).filter(Boolean);
  const s = String(raw).trim();
  if (!s) return [];
  if (s.startsWith("[")) {
    try {
      const arr = JSON.parse(s);
      if (Array.isArray(arr)) return arr.map(parseWorkspaceUriItem).filter(Boolean);
    } catch (_) {
      /* fall through to single URI */
    }
  }
  const single = parseWorkspaceUriItem(s);
  return single ? [single] : [];
}

function matchesRoot(uris, root) {
  const normRoot = normalizeRoot(root);
  if (!normRoot || !Array.isArray(uris) || uris.length === 0) return false;
  const targets = new Set([normRoot.toLowerCase()]);
  const wtBases = [
    normalizeRoot(path.posix.join(normRoot, "..", ".worktrees", path.posix.basename(normRoot))).toLowerCase(),
  ];
  // When running from inside `<parent>/.worktrees/<repo>/<branch>`, match the
  // main repo and all sibling linked worktrees too.
  const wtMatch = normRoot.match(/^(.+)\/\.worktrees\/([^/]+)\/[^/]+$/);
  if (wtMatch) {
    const mainRoot = `${wtMatch[1]}/${wtMatch[2]}`.toLowerCase();
    targets.add(mainRoot);
    wtBases.push(`${wtMatch[1]}/.worktrees/${wtMatch[2]}`.toLowerCase());
  }
  for (const uri of uris) {
    const u = normalizeRoot(uri).toLowerCase();
    if (!u) continue;
    if (targets.has(u)) return true;
    for (const base of wtBases) {
      if (base && u.startsWith(base + "/")) return true;
    }
  }
  return false;
}

function decodeAgyArgValue(v) {
  if (typeof v !== "string") return v;
  const trimmed = v.trim();
  if (!trimmed) return v;
  try {
    return JSON.parse(trimmed);
  } catch (_) {
    return v;
  }
}

function decodeAgyArgs(args) {
  if (args == null) return {};
  if (typeof args === "string") {
    try {
      const parsed = JSON.parse(args);
      return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? decodeAgyArgs(parsed) : { raw: parsed };
    } catch (_) {
      return { raw: args };
    }
  }
  if (typeof args !== "object" || Array.isArray(args)) return {};
  const out = {};
  for (const [k, v] of Object.entries(args)) {
    out[k] = decodeAgyArgValue(v);
  }
  return out;
}

function isPlannerModel(model) {
  return /(?:neon|carbon|opus)/i.test(String(model || ""));
}

function isExecutorModel(model) {
  return /(?:hydrogen|flash)/i.test(String(model || ""));
}

function inferAgyProvider(model) {
  const m = String(model || "");
  if (/^claude-/i.test(m)) return "anthropic";
  if (/^gemini-|^Orchestrator/i.test(m)) return "google";
  return m && m !== "?" ? "agy" : "?";
}

function parseTranscript(text, opts = {}) {
  const sessionId = opts.sessionId || "";
  const entries = [];
  for (const rawLine of String(text || "").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    try {
      entries.push(JSON.parse(line));
    } catch (_) {
      /* ignore torn lines */
    }
  }

  let personaGrant = null;
  let persona = null;
  let firstUserSeen = false;

  let turns = 0;
  let plannerTurns = 0;
  let executorTurns = 0;
  let exitPlanModeCount = 0;
  let workflowDispatches = 0;
  let subagentDispatches = 0;
  let hookDenials = 0;
  let toolErrors = 0;
  const modelCounts = new Map();
  const tokens = { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 };
  const parts = [];
  let minTs = null;
  let maxTs = null;

  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    if (!entry || typeof entry !== "object") continue;
    const ts = parseAgyTimestamp(entry.created_at || entry.ts || entry.timestamp);
    if (ts != null) {
      if (minTs == null || ts < minTs) minTs = ts;
      if (maxTs == null || ts > maxTs) maxTs = ts;
    }

    if (entry.type === "USER_INPUT" && !firstUserSeen) {
      firstUserSeen = true;
      const m = String(entry.content || "").match(GRANT_TAG_RE);
      if (m) {
        personaGrant = m[1];
        persona = personaGrant.replace(/-[0-9a-f]{12}$/, "");
      }
      continue;
    }

    if (entry.type !== "PLANNER_RESPONSE") continue;

    turns += 1;
    tokens.input += num(entry.input_tokens);
    tokens.output += num(entry.output_tokens);
    tokens.cacheRead += num(entry.cache_read_tokens);
    tokens.cacheWrite += num(entry.cache_write_tokens ?? entry.cache_creation_tokens);
    tokens.reasoning += num(entry.reasoning_tokens ?? entry.thinking_tokens);

    const modelName = entry.model ? String(entry.model).trim() : "";
    if (modelName) {
      modelCounts.set(modelName, (modelCounts.get(modelName) || 0) + 1);
      if (isPlannerModel(modelName)) plannerTurns += 1;
      else if (isExecutorModel(modelName)) executorTurns += 1;
    }

    const toolCalls = Array.isArray(entry.tool_calls) ? entry.tool_calls : [];
    const generics = [];
    for (let j = i + 1; j < entries.length && generics.length < toolCalls.length; j++) {
      const next = entries[j];
      if (!next || typeof next !== "object") continue;
      if (next.type === "PLANNER_RESPONSE" || next.type === "USER_INPUT") break;
      if (next.type === "GENERIC") generics.push(next);
    }

    for (let k = 0; k < toolCalls.length; k++) {
      const tc = toolCalls[k] || {};
      const tool = String(tc.name || tc.tool || "?");
      const decodedArgs = decodeAgyArgs(tc.args ?? tc.arguments ?? tc.input);
      if (tool === "exit_plan_mode") exitPlanModeCount += 1;
      else if (tool === "run_workflow") workflowDispatches += 1;
      else if (tool === "invoke_subagent") subagentDispatches += 1;

      const generic = generics[k] || null;
      const isError = Boolean(generic && (generic.status === "ERROR" || generic.error));
      const errorText = String((generic && (generic.error || (isError ? generic.content : ""))) || "");
      const hookDenied = Boolean(isError && HOOK_DENY_RE.test(errorText));
      if (isError) toolErrors += 1;
      if (hookDenied) hookDenials += 1;

      const outputStr = generic ? String(generic.content || generic.error || "") : "";
      parts.push({
        session_id: sessionId,
        runtime: "agy",
        tool,
        input: JSON.stringify(decodedArgs),
        status: isError ? "error" : "completed",
        outputLen: outputStr.length,
        time_created: ts,
        hookDenied,
        error: isError ? errorText.slice(0, 300) : null,
      });
    }
  }

  const models = [...modelCounts.keys()].sort();
  const isOrchestrator = exitPlanModeCount > 0 || (plannerTurns > 0 && executorTurns > 0);
  let model = "?";
  if (isOrchestrator) {
    model = models.some((m) => /carbon/i.test(m)) ? "Orchestrator (Carbon)" : "Orchestrator (Neon)";
  } else if (models.length > 0) {
    model = [...modelCounts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0][0];
  }
  const provider = inferAgyProvider(model);
  const splitDenom = plannerTurns + executorTurns;
  const handoffRatio = splitDenom > 0 ? executorTurns / splitDenom : null;

  return {
    turns,
    tokens,
    models,
    model,
    provider,
    plannerTurns,
    executorTurns,
    exitPlanModeCount,
    isOrchestrator,
    handoffRatio,
    personaGrant,
    persona,
    workflowDispatches,
    subagentDispatches,
    hookDenials,
    toolErrors,
    parts,
    minTs,
    maxTs,
  };
}

function computeLoops(parts, stuck) {
  const threshold = Number.isFinite(stuck?.identical_tool_calls) ? stuck.identical_tool_calls : 3;
  const counts = new Map();
  for (const row of parts) {
    if (AGY_EXEMPT_TOOLS.has(row.tool)) continue;
    let input = null;
    if (row.input != null) {
      try {
        input = JSON.parse(row.input);
      } catch (_) {
        input = { raw: String(row.input) };
      }
    }
    if (CG.isLoopExempt(row.tool, input)) continue;
    const key = CG.loopKey(row.tool, input);
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  let maxIdentical = 0;
  const loops = [];
  for (const [key, count] of counts) {
    if (count > maxIdentical) maxIdentical = count;
    if (count >= threshold) {
      const [tool] = key.split(":");
      loops.push({ tool, hash: CG.shortHash(key), count });
    }
  }
  loops.sort((a, b) => b.count - a.count || a.hash.localeCompare(b.hash));
  return { maxIdentical, loops: loops.slice(0, 10) };
}

function collectDescendantsIds(rows, targetRawId) {
  const byId = new Map(rows.map((r) => [String(r.conversation_id), r]));
  if (!byId.has(targetRawId)) return new Set();
  const children = new Map();
  for (const r of rows) {
    const pid = r.parent_conversation_id ? String(r.parent_conversation_id).trim() : "";
    if (!pid) continue;
    if (!children.has(pid)) children.set(pid, []);
    children.get(pid).push(String(r.conversation_id));
  }
  let root = byId.get(targetRawId);
  let guard = 0;
  while (root && root.parent_conversation_id && byId.has(String(root.parent_conversation_id)) && guard++ < 1000) {
    root = byId.get(String(root.parent_conversation_id));
  }
  const keep = new Set();
  const queue = [String(root.conversation_id)];
  while (queue.length) {
    const id = queue.shift();
    if (keep.has(id)) continue;
    keep.add(id);
    for (const c of children.get(id) || []) queue.push(c);
  }
  return keep;
}

function collectAgyStats(opts = {}) {
  const dbPath = resolveAgyDbPath(opts);
  const brainDir = resolveBrainDir(opts);
  const exists = opts.exists || fs.existsSync;
  const readFile = opts.readFile || ((f) => fs.readFileSync(f, "utf8"));
  const root = normalizeRoot(opts.root || process.cwd());
  const sinceMs = opts.sinceMs != null ? opts.sinceMs : null;

  if (!opts.query && !exists(dbPath)) {
    if (opts.strict) {
      throw new Error(`agy store unreachable: ${dbPath} not found`);
    }
    return {
      available: false,
      meta: { db: dbPath, brainDir, note: "agy store not found" },
      sessions: [],
      parts: [],
    };
  }

  let rows;
  try {
    const query = opts.query || makeAgyQuery(dbPath, opts);
    rows = query(
      "SELECT conversation_id, title, step_count, last_modified_time, workspace_uris, " +
        "status, project_id, agent_name, parent_conversation_id, nesting_depth, last_user_input_time " +
        "FROM conversation_summaries ORDER BY last_modified_time ASC"
    );
  } catch (e) {
    if (opts.strict) throw e;
    return {
      available: false,
      meta: { db: dbPath, brainDir, note: e.message },
      sessions: [],
      parts: [],
    };
  }

  const requestedRawId = opts.session ? rawConversationId(opts.session) : null;
  const sessionScopeIds = requestedRawId ? collectDescendantsIds(rows, requestedRawId) : null;

  const sessions = [];
  const allParts = [];

  for (const row of rows || []) {
    const convId = String(row.conversation_id || "").trim();
    if (!convId) continue;
    const uris = parseWorkspaceUris(row.workspace_uris);

    if (sessionScopeIds) {
      if (!sessionScopeIds.has(convId)) continue;
    } else if (!matchesRoot(uris, root)) {
      continue;
    }

    const updatedMs = parseAgyTimestamp(row.last_modified_time);
    const createdMs = parseAgyTimestamp(row.last_user_input_time) ?? updatedMs;
    const windowTs = updatedMs ?? createdMs;
    if (!sessionScopeIds && sinceMs != null && windowTs != null && windowTs < sinceMs) {
      continue;
    }

    const sessionId = normalizeAgySessionId(convId);
    const parentRaw = row.parent_conversation_id ? String(row.parent_conversation_id).trim() : "";
    const parentId = parentRaw ? normalizeAgySessionId(parentRaw) : null;

    const tp = transcriptPathFor(brainDir, convId, exists);
    let parsed = null;
    if (tp) {
      try {
        parsed = parseTranscript(readFile(tp), { sessionId });
      } catch (_) {
        parsed = null;
      }
    }

    const parts = parsed ? parsed.parts : [];
    const { maxIdentical, loops } = computeLoops(parts, opts.stuck);
    const timeCreated = (parsed && parsed.minTs) ?? createdMs;
    const timeUpdated = (parsed && parsed.maxTs) ?? updatedMs;

    const session = {
      id: sessionId,
      parentId,
      runtime: "agy",
      title: row.title || "",
      directory: uris[0] || "",
      agent: (parsed && parsed.persona) || (row.agent_name || null),
      model: parsed ? parsed.model : "?",
      provider: parsed ? parsed.provider : "google",
      cost: 0,
      costObserved: false,
      tokens: parsed
        ? parsed.tokens
        : { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 },
      turns: parsed ? parsed.turns : 0,
      toolCalls: parts.length,
      maxIdentical,
      loops,
      timeCreated,
      timeUpdated,
      agy: {
        conversationId: convId,
        models: parsed ? parsed.models : [],
        plannerTurns: parsed ? parsed.plannerTurns : 0,
        executorTurns: parsed ? parsed.executorTurns : 0,
        exitPlanModeCount: parsed ? parsed.exitPlanModeCount : 0,
        isOrchestrator: parsed ? parsed.isOrchestrator : false,
        handoffRatio: parsed ? parsed.handoffRatio : null,
        personaGrant: parsed ? parsed.personaGrant : null,
        persona: parsed ? parsed.persona : null,
        workflowDispatches: parsed ? parsed.workflowDispatches : 0,
        subagentDispatches: parsed ? parsed.subagentDispatches : 0,
        hookDenials: parsed ? parsed.hookDenials : 0,
        toolErrors: parsed ? parsed.toolErrors : 0,
        stepCount: num(row.step_count),
        transcriptFound: Boolean(tp && parsed),
      },
    };
    sessions.push(session);
    allParts.push(...parts);
  }

  return {
    available: true,
    meta: { db: dbPath, brainDir, matchedConversations: sessions.length },
    sessions,
    parts: allParts,
  };
}

function summarizeByRuntime(sessions) {
  const map = new Map();
  const byId = new Map((sessions || []).map((s) => [s.id, s]));
  for (const s of sessions || []) {
    const rt = s.runtime || (String(s.id || "").startsWith("agy:") ? "agy" : "opencode");
    if (!map.has(rt)) {
      map.set(rt, {
        sessions: 0,
        primarySessions: 0,
        subagentSessions: 0,
        cost: 0,
        costObservedSessions: 0,
        turns: 0,
        toolCalls: 0,
        tokens: { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 },
        cacheReadShare: null,
      });
    }
    const r = map.get(rt);
    const isChild = Boolean(s.parentId && byId.has(s.parentId));
    r.sessions += 1;
    if (isChild) r.subagentSessions += 1;
    else r.primarySessions += 1;
    r.cost += num(s.cost);
    if (s.costObserved !== false && rt !== "agy") r.costObservedSessions += 1;
    r.turns += num(s.turns);
    r.toolCalls += num(s.toolCalls);
    for (const k of Object.keys(r.tokens)) {
      r.tokens[k] += num(s.tokens && s.tokens[k]);
    }
  }
  const out = {};
  for (const [rt, r] of map) {
    const denom = r.tokens.input + r.tokens.cacheRead + r.tokens.cacheWrite;
    r.cacheReadShare = denom > 0 ? r.tokens.cacheRead / denom : null;
    out[rt] = r;
  }
  return out;
}

function summarizeAgyEfficiency(sessions) {
  const agySessions = (sessions || []).filter(
    (s) => s.runtime === "agy" || String(s.id || "").startsWith("agy:")
  );
  let orchestratorSessions = 0;
  let exitPlanModeCalls = 0;
  let plannerTurns = 0;
  let executorTurns = 0;
  let personaGrantSessions = 0;
  let workflowDispatches = 0;
  let subagentDispatches = 0;
  let hookDenials = 0;
  let toolCalls = 0;
  let toolErrors = 0;
  const tokens = { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 };

  for (const s of agySessions) {
    const a = s.agy || {};
    if (a.isOrchestrator) orchestratorSessions += 1;
    exitPlanModeCalls += num(a.exitPlanModeCount);
    plannerTurns += num(a.plannerTurns);
    executorTurns += num(a.executorTurns);
    if (a.personaGrant) personaGrantSessions += 1;
    workflowDispatches += num(a.workflowDispatches);
    subagentDispatches += num(a.subagentDispatches);
    hookDenials += num(a.hookDenials);
    toolCalls += num(s.toolCalls);
    toolErrors += num(a.toolErrors);
    for (const k of Object.keys(tokens)) {
      tokens[k] += num(s.tokens && s.tokens[k]);
    }
  }

  const splitDenom = plannerTurns + executorTurns;
  const inputDenom = tokens.input + tokens.cacheRead + tokens.cacheWrite;
  const primaryCount = agySessions.filter((s) => !(s.agy && s.agy.personaGrant) && !s.parentId).length;
  const dispatchHits = agySessions.filter(
    (s) => ((s.agy && (s.agy.workflowDispatches || 0) + (s.agy.subagentDispatches || 0)) || 0) > 0
  ).length;

  return {
    sessions: agySessions.length,
    orchestratorSessions,
    exitPlanModeCalls,
    plannerTurns,
    executorTurns,
    handoffRatio: splitDenom > 0 ? executorTurns / splitDenom : null,
    personaGrantSessions,
    workflowDispatches,
    subagentDispatches,
    personaDispatchRate: primaryCount > 0 ? Math.min(1, dispatchHits / primaryCount) : null,
    hookDenials,
    toolCalls,
    toolErrors,
    hookDenialRate: toolCalls > 0 ? hookDenials / toolCalls : null,
    toolErrorRate: toolCalls > 0 ? toolErrors / toolCalls : null,
    tokens,
    cacheReadShare: inputDenom > 0 ? tokens.cacheRead / inputDenom : null,
  };
}

module.exports = {
  DEFAULT_AGY_REL,
  GRANT_TAG_RE,
  AGY_EXEMPT_TOOLS,
  resolveAgyRoot,
  resolveAgyDbPath,
  resolveBrainDir,
  transcriptPathFor,
  makeAgyQuery,
  noAgyEngineError,
  normalizeRoot,
  rawConversationId,
  normalizeAgySessionId,
  parseAgyTimestamp,
  parseWorkspaceUris,
  matchesRoot,
  decodeAgyArgValue,
  decodeAgyArgs,
  parseTranscript,
  computeLoops,
  collectAgyStats,
  summarizeByRuntime,
  summarizeAgyEfficiency,
};
