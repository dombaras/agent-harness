"use strict";
/*
 * runtime-invocation-lib — the pure runtime contract shared by the self-healing
 * repair dispatcher (F-092 Phase 5a) and the orchestrator workers (F-099
 * Phase 5b).
 *
 * Pure by contract: no fs, no clock, no network, no child processes. Callers
 * inject the prompt/model/schema and own the actual spawn. Keeping one shape
 * here means `opencode run` and `agy -p --output-format json` are never forked
 * into two drifting implementations.
 */

const RUNTIMES = Object.freeze(["opencode", "agy"]);
const AUTO_RUNTIME_ORDER = Object.freeze(["opencode", "agy"]);
const QUOTA_FAILURE_RE =
  /\b(?:insufficient (?:balance|funds|credits?|quota)|funds? (?:error|exhausted)|quota (?:exceeded|exhausted)|credits? (?:exhausted|expired|insufficient)|usage limit|billing (?:error|issue)|payment required|top[- ]?up|http 402)\b/i;
const TECHNICAL_FAILURE_RE =
  /\b(?:econnrefused|enotfound|etimedout|eai_again|network|rate limit|429|401|403|unauthorized|forbidden|auth(?:entication)? (?:error|failed)|api key|enomem|enospc|out of memory|no space left)\b/i;

/* Resolve the operator's runtime choice. `auto` is the only value that permits
 * a failover hop, and the order is deterministic (opencode first: zero change
 * for the default path). Policy may pin a single runtime; a typo refuses. */
function resolveRepairRuntime(requested, policy = {}) {
  const raw = String(requested || policy?.repair?.agent || "opencode").trim().toLowerCase();
  if (raw === "auto") return { requested: "auto", order: [...AUTO_RUNTIME_ORDER], failover: true };
  if (!RUNTIMES.includes(raw)) {
    throw new Error(`heal: invalid agent "${raw}" (expected ${RUNTIMES.join(", ")}, or auto).`);
  }
  return { requested: raw, order: [raw], failover: false };
}

/* A headless invocation is an argv array (never a shell string). `agy` uses the
 * strict JSON schema contract; `opencode` keeps the established `run` shape. */
function buildRepairInvocation(runtime, opts = {}) {
  if (!RUNTIMES.includes(runtime)) throw new Error(`heal: unknown repair runtime "${runtime}"`);
  const prompt = String(opts.prompt || "");
  const model = opts.model ? String(opts.model) : null;
  if (runtime === "agy") {
    const bin = opts.bin || "agy";
    const args = ["-p", prompt, "--output-format", "json"];
    if (opts.schemaPath) args.push("--json-schema", opts.schemaPath);
    if (model) args.push("--model", model);
    const label = `${bin} -p <prompt> --output-format json${opts.schemaPath ? " --json-schema <schema>" : ""}${model ? ` --model ${model}` : ""}`;
    return { runtime, bin, args, label };
  }
  const bin = opts.bin || "opencode";
  const agent = opts.agent ? String(opts.agent) : null;
  const args = ["run", ...(agent ? ["--agent", agent] : []), ...(model ? ["-m", model] : []), prompt];
  return {
    runtime,
    bin,
    args,
    label: `${bin} run${agent ? ` --agent ${agent}` : ""}${model ? ` -m ${model}` : ""} <prompt>`,
  };
}

/* Classify a headless attempt. A quota/funds stop is the only failure that may
 * ever fail over (and only when the operator asked for `auto`); everything else
 * is a stop so a provider is never changed silently. */
function classifyRepairResult(result = {}) {
  const text = [result.stdout, result.stderr, result.error].filter(Boolean).join("\n");
  if (result.ok) return { ok: true, outcome: "passed", quota: false, technical: false, reason: "exit 0", text };
  if (result.aborted) return { ok: false, outcome: "aborted", quota: false, technical: false, reason: "kill switch engaged", text };
  if (result.timed_out) return { ok: false, outcome: "timeout", quota: false, technical: false, reason: "timeout", text };
  const quota = QUOTA_FAILURE_RE.test(text);
  const technical = TECHNICAL_FAILURE_RE.test(text) || Boolean(result.error);
  return {
    ok: false,
    outcome: quota ? "quota" : technical ? "technical" : "failed",
    quota,
    technical,
    reason: quota ? "quota/funds failure" : technical ? "technical failure" : `exit ${result.exit_code == null ? "?" : result.exit_code}`,
    text,
  };
}

/* The structured finish object, when the runtime emits one. Parsing is
 * best-effort: the exit code + verification command remain the oracle. */
function parseRepairAgentResult(runtime, stdout) {
  const text = String(stdout || "").trim();
  if (!text) return null;
  const candidates = runtime === "agy" ? [text, ...text.split(/\r?\n/).reverse()] : [...text.split(/\r?\n/).reverse(), text];
  for (const candidate of candidates) {
    try {
      const obj = JSON.parse(candidate);
      if (obj && typeof obj === "object" && !Array.isArray(obj)) return obj;
    } catch (_) {
      /* not JSON — keep looking */
    }
  }
  return null;
}

module.exports = {
  RUNTIMES,
  REPAIR_RUNTIMES: RUNTIMES,
  AUTO_RUNTIME_ORDER,
  QUOTA_FAILURE_RE,
  TECHNICAL_FAILURE_RE,
  resolveRepairRuntime,
  buildRepairInvocation,
  classifyRepairResult,
  parseRepairAgentResult,
};
