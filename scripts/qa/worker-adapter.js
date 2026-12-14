"use strict";
/*
 * worker-adapter — async streaming workers for OpenCode (v2 NDJSON) and agy
 * (stream-json), aligned with the autonomous-agent-upgrade §7.4 contract.
 *
 * - opencode: `run --standalone --format json [--session <id>]`
 * - agy:      `-p <prompt> --output-format stream-json [--json-schema <path>]
 *              [--print-timeout <duration>]`
 *
 * Parsing is pure and tolerant; execution uses async spawn with a process
 * group, heartbeat callback, stall watchdog and abort poll. The parsed stream
 * captures sessionID, tool timeline, text and token/cost telemetry so bounded
 * repair turns can resume the same session without replaying a transcript.
 */

const { spawn } = require("child_process");
const path = require("path");

function tail(text, max = 65536) {
  const s = String(text || "");
  return s.length > max ? s.slice(-max) : s;
}

/* Build the argv for one streaming runtime attempt. Never a shell string. */
function buildInvocation(runtime, opts = {}) {
  const name = String(runtime || "opencode").toLowerCase();
  const prompt = String(opts.prompt || "");
  const model = opts.model ? String(opts.model) : null;
  const agent = opts.agent ? String(opts.agent) : null;
  if (name === "agy") {
    const bin = opts.bin || "agy";
    const args = ["-p", prompt, "--output-format", "stream-json"];
    if (opts.schemaPath) args.push("--json-schema", String(opts.schemaPath));
    if (opts.printTimeout) args.push("--print-timeout", String(opts.printTimeout));
    if (opts.sessionId) args.push("--session", String(opts.sessionId));
    if (model) args.push("--model", model);
    if (agent) args.push("--agent", agent);
    return {
      runtime: "agy",
      bin,
      args,
      label: `${bin} -p <prompt> --output-format stream-json${opts.schemaPath ? " --json-schema <schema>" : ""}${opts.sessionId ? " --session <id>" : ""}`,
    };
  }
  if (name !== "opencode") throw new Error(`worker-adapter: unknown runtime "${name}"`);
  const bin = opts.bin || "opencode";
  const args = ["run", "--standalone", "--format", "json"];
  if (opts.sessionId) args.push("--session", String(opts.sessionId));
  if (opts.auto !== false) args.push("--auto");
  if (agent) args.push("--agent", agent);
  if (model) args.push("-m", model);
  args.push(prompt);
  return {
    runtime: "opencode",
    bin,
    args,
    label: `${bin} run --standalone --format json${opts.sessionId ? " --session <id>" : ""}${agent ? ` --agent ${agent}` : ""}${model ? ` -m ${model}` : ""} <prompt>`,
  };
}

function parseJsonLine(line) {
  const raw = String(line || "").trim();
  if (!raw) return null;
  try {
    const value = JSON.parse(raw);
    return value && typeof value === "object" ? value : null;
  } catch (_) {
    return null;
  }
}

function normalizeTokens(tokens) {
  if (!tokens || typeof tokens !== "object") return null;
  const out = {
    input: Number(tokens.input || tokens.input_tokens || tokens.prompt_tokens || 0),
    output: Number(tokens.output || tokens.output_tokens || tokens.completion_tokens || 0),
  };
  if (tokens.cache && typeof tokens.cache === "object") {
    out.cache_read = Number(tokens.cache.read || tokens.cache_read || 0);
    out.cache_write = Number(tokens.cache.write || tokens.cache_write || 0);
  }
  if (Number.isFinite(Number(tokens.total))) out.total = Number(tokens.total);
  return out;
}

function addTokens(acc, tokens) {
  const t = normalizeTokens(tokens);
  if (!t) return acc;
  const next = acc || { input: 0, output: 0, cache_read: 0, cache_write: 0, total: 0 };
  next.input += t.input || 0;
  next.output += t.output || 0;
  next.cache_read += t.cache_read || 0;
  next.cache_write += t.cache_write || 0;
  next.total += t.total || (t.input || 0) + (t.output || 0);
  return next;
}

function extractSessionId(ev) {
  const candidates = [
    ev && ev.sessionID,
    ev && ev.session_id,
    ev && ev.sessionId,
    ev && ev.part && ev.part.sessionID,
    ev && ev.part && ev.part.session_id,
    ev && ev.data && ev.data.sessionID,
    ev && ev.properties && ev.properties.sessionID,
    ev && ev.message && ev.message.sessionID,
  ];
  for (const c of candidates) if (typeof c === "string" && c.trim()) return c.trim();
  return null;
}

function extractText(ev) {
  const part = ev && ev.part && typeof ev.part === "object" ? ev.part : null;
  const data = ev && ev.data && typeof ev.data === "object" ? ev.data : null;
  const candidates = [
    part && typeof part.text === "string" ? part.text : null,
    data && typeof data.text === "string" ? data.text : null,
    typeof ev.text === "string" ? ev.text : null,
    typeof ev.content === "string" ? ev.content : null,
    typeof ev.message === "string" ? ev.message : null,
    typeof ev.result === "string" ? ev.result : null,
    data && typeof data.content === "string" ? data.content : null,
  ];
  for (const c of candidates) if (c != null) return c;
  return "";
}

function toolNameOf(ev) {
  const part = ev && ev.part && typeof ev.part === "object" ? ev.part : null;
  const data = ev && ev.data && typeof ev.data === "object" ? ev.data : null;
  const candidates = [
    part && part.tool,
    part && part.name,
    data && data.tool,
    data && data.name,
    ev.tool,
    ev.name,
  ];
  for (const c of candidates) if (typeof c === "string" && c.trim()) return c.trim();
  return null;
}

function isToolEvent(ev) {
  const type = String((ev && (ev.type || ev.event)) || "").toLowerCase();
  const partType = String((ev && ev.part && ev.part.type) || "").toLowerCase();
  return type.includes("tool") || partType === "tool" || Boolean(toolNameOf(ev));
}

/* Parse OpenCode `--format json` NDJSON (also tolerant of legacy single JSON). */
function parseOpenCodeNdjson(input) {
  const lines = Array.isArray(input)
    ? input
    : String(input || "")
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean);
  const events = [];
  let sessionID = null;
  let text = "";
  let agentResult = null;
  let tokens = null;
  let cost = 0;
  let hasCost = false;
  const tools = [];
  for (const line of lines) {
    const ev = typeof line === "object" && line ? line : parseJsonLine(line);
    if (!ev) continue;
    events.push(ev);
    const sid = extractSessionId(ev);
    if (sid) sessionID = sid;
    const chunk = extractText(ev);
    if (chunk) text += chunk;
    if (isToolEvent(ev)) {
      const part = ev.part && typeof ev.part === "object" ? ev.part : ev;
      tools.push({
        name: toolNameOf(ev) || "tool",
        status: String(part.state || part.status || ev.type || "observed"),
        tool_call_id: part.callID || part.id || ev.id || null,
        input: part.input || part.args || null,
        output: part.output || part.result || null,
      });
    }
    const tok = (ev.part && ev.part.tokens) || ev.tokens;
    if (tok) tokens = addTokens(tokens, tok);
    const c = (ev.part && ev.part.cost) != null ? ev.part.cost : ev.cost;
    if (typeof c === "number" && Number.isFinite(c)) {
      cost += c;
      hasCost = true;
    }
    if (ev.result && typeof ev.result === "object" && !Array.isArray(ev.result)) agentResult = ev.result;
    else if (ev.type === "result" && ev.result && typeof ev.result === "string") {
      const parsed = parseJsonLine(ev.result);
      if (parsed) agentResult = parsed;
    }
  }
  if (!agentResult) {
    for (const candidate of text.split(/\r?\n/).reverse().concat([text])) {
      const parsed = parseJsonLine(candidate);
      if (parsed) {
        agentResult = parsed;
        break;
      }
    }
  }
  return {
    runtime: "opencode",
    sessionID,
    events,
    text,
    agentResult,
    tools,
    tokens,
    cost: hasCost ? cost : null,
  };
}

/* Parse agy `--output-format stream-json` output. */
function parseAgyStreamJson(input) {
  const parsed = parseOpenCodeNdjson(input);
  return { ...parsed, runtime: "agy" };
}

function parseTranscript(runtime, output) {
  const name = String(runtime || "opencode").toLowerCase();
  return name === "agy" ? parseAgyStreamJson(output) : parseOpenCodeNdjson(output);
}

function parseNdjson(input, runtime) {
  return parseTranscript(runtime || "opencode", input);
}

/* Async spawn with streaming NDJSON, heartbeat, stall watchdog and process-group
 * kill. Returns a transport attempt plus the parsed stream telemetry. */
function runStreaming(invocation, opts = {}) {
  const argv = Array.isArray(invocation) ? invocation : [invocation.bin, ...invocation.args];
  const runtime = !Array.isArray(invocation) && invocation && invocation.runtime ? invocation.runtime : opts.runtime || "opencode";
  return new Promise((resolve) => {
    const started = Date.now();
    const timeoutMs = opts.timeoutMs != null ? Math.max(50, Number(opts.timeoutMs) || 0) : 45 * 60 * 1000;
    const stallTimeoutMs = opts.stallTimeoutMs != null ? Math.max(50, Number(opts.stallTimeoutMs) || 0) : 8 * 60 * 1000;
    const pollMs = opts.pollMs != null ? Math.max(25, Number(opts.pollMs) || 0) : Math.max(100, Number(opts.heartbeatMs) || 2000);
    const killGraceMs = opts.killGraceMs != null ? Math.max(10, Number(opts.killGraceMs) || 0) : 3000;
    let stdout = "";
    let stderr = "";
    let lineBuf = "";
    let timedOut = false;
    let stalled = false;
    let aborted = false;
    let settled = false;
    let terminating = false;
    let timer = null;
    let poll = null;
    let killTimer = null;
    let heartbeatTimer = null;
    let child;
    let lastActivity = Date.now();
    try {
      child = spawn(argv[0], argv.slice(1), {
        cwd: opts.root,
        env: { ...process.env, AGENT_HARNESS_ORCHESTRATOR_WORKER: "1", ...(opts.env || {}) },
        stdio: ["ignore", "pipe", "pipe"],
        detached: process.platform !== "win32",
      });
    } catch (err) {
      resolve({ ok: false, exit_code: null, signal: null, timed_out: false, stalled: false, aborted: false, error: err.message, stdout: "", stderr: "", duration_ms: 0, ...parseTranscript(runtime, "") });
      return;
    }
    const finish = (code, signal, error) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (poll) clearInterval(poll);
      if (killTimer) clearTimeout(killTimer);
      if (heartbeatTimer) clearInterval(heartbeatTimer);
      if (lineBuf.trim()) processLine(lineBuf);
      const parsed = parseTranscript(runtime, stdout);
      resolve({
        ok: code === 0 && !timedOut && !stalled && !aborted && !error,
        exit_code: code,
        signal: signal || null,
        timed_out: timedOut,
        stalled,
        aborted,
        error: error ? error.message : stalled ? "worker stalled (no activity)" : timedOut ? "worker timed out" : null,
        stdout: tail(stdout),
        stderr: tail(stderr),
        duration_ms: Date.now() - started,
        ...parsed,
      });
    };
    const kill = (signal) => {
      try {
        if (process.platform !== "win32" && child.pid) process.kill(-child.pid, signal);
        else child.kill(signal);
      } catch (_) {
        try {
          child.kill(signal);
        } catch (_) {
          /* already gone */
        }
      }
    };
    const terminate = () => {
      if (terminating) return;
      terminating = true;
      kill("SIGTERM");
      killTimer = setTimeout(() => kill("SIGKILL"), killGraceMs);
    };
    const processLine = (line) => {
      const ev = parseJsonLine(line);
      if (ev && typeof opts.onEvent === "function") {
        try {
          opts.onEvent(ev);
        } catch (_) {
          /* observer must not break the worker */
        }
      }
    };
    child.stdout.on("data", (chunk) => {
      lastActivity = Date.now();
      const text = chunk.toString();
      stdout = tail(stdout + text);
      lineBuf += text;
      let nl;
      while ((nl = lineBuf.indexOf("\n")) !== -1) {
        const line = lineBuf.slice(0, nl);
        lineBuf = lineBuf.slice(nl + 1);
        processLine(line);
      }
    });
    child.stderr.on("data", (chunk) => {
      lastActivity = Date.now();
      stderr = tail(stderr + chunk.toString());
    });
    child.on("error", (err) => finish(null, null, err));
    child.on("close", (code, signal) => finish(code, signal, null));
    timer = setTimeout(() => {
      timedOut = true;
      terminate();
    }, timeoutMs);
    poll = setInterval(() => {
      if (settled || terminating) return;
      if (stallTimeoutMs > 0 && Date.now() - lastActivity >= stallTimeoutMs) {
        stalled = true;
        terminate();
        return;
      }
      if (typeof opts.shouldAbort === "function" && opts.shouldAbort()) {
        aborted = true;
        terminate();
      }
    }, pollMs);
    if (typeof opts.onHeartbeat === "function" && opts.heartbeatMs) {
      heartbeatTimer = setInterval(() => {
        try {
          opts.onHeartbeat({ elapsed_ms: Date.now() - started, pid: child.pid || null });
        } catch (_) {
          /* observer must not break the worker */
        }
      }, opts.heartbeatMs);
    }
  });
}

async function runAdapter(runtime, opts = {}) {
  const invocation = buildInvocation(runtime, opts);
  const result = await runStreaming(invocation, opts);
  return { ...result, invocation, sessionId: result.sessionID || null };
}

const runStreamingWorker = runAdapter;

module.exports = {
  buildInvocation,
  buildWorkerInvocation: buildInvocation,
  resumeInvocation: (runtime, sessionId, prompt, opts = {}) =>
    buildInvocation(runtime, { ...opts, sessionId, prompt }),
  parseJsonLine,
  parseNdjson,
  parseOpenCodeNdjson,
  parseAgyStreamJson,
  parseTranscript,
  runStreaming,
  runAdapter,
  runStreamingWorker,
};
