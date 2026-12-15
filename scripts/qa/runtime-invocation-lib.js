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

const { z } = require("./vendor/zod.cjs");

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
    if (opts.sessionId) args.push("--session", String(opts.sessionId));
    if (model) args.push("--model", model);
    const label = `${bin} -p <prompt> --output-format json${opts.schemaPath ? " --json-schema <schema>" : ""}${opts.sessionId ? " --session <id>" : ""}${model ? ` --model ${model}` : ""}`;
    return { runtime, bin, args, label };
  }
  const bin = opts.bin || "opencode";
  const agent = opts.agent ? String(opts.agent) : null;
  const args = [
    "run",
    ...(opts.sessionId ? ["--session", String(opts.sessionId)] : []),
    ...(agent ? ["--agent", agent] : []),
    ...(model ? ["-m", model] : []),
    prompt,
  ];
  return {
    runtime,
    bin,
    args,
    label: `${bin} run${opts.sessionId ? " --session <id>" : ""}${agent ? ` --agent ${agent}` : ""}${model ? ` -m ${model}` : ""} <prompt>`,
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

/* Structured finish payload — Zod v4 is the single source for validation,
 * JSON-Schema emission and repair hints. It is advisory only: malformed or
 * missing JSON never overrides a green deterministic verifier. */
const BlockerSchema = z
  .object({
    kind: z.enum(["missing_context", "environment", "policy", "tool_failure"]).optional(),
    question: z.string().optional(),
    attempted: z.array(z.string()).default([]),
  })
  .loose();

const WorkerResultSchema = z
  .object({
    result: z.enum(["ready", "blocked", "needs_input"]),
    files_changed: z.array(z.string()).default([]),
    evidence: z.string().default(""),
    assumptions: z.array(z.string()).optional(),
    deferred_risks: z.array(z.string()).default([]),
    blocker: BlockerSchema.optional(),
    tests_run: z
      .array(z.object({ cmd: z.string(), ok: z.boolean() }).loose())
      .optional(),
  })
  .loose();

function buildWorkerResultJsonSchema() {
  const schema = z.toJSONSchema(WorkerResultSchema);
  schema.$schema = "https://json-schema.org/draft/2020-12/schema";
  return schema;
}

/* Job brief captured from a board row; validated at the take boundary so a
 * malformed brief cannot enter the durable journal. All extra fields allowed. */
const JobBriefSchema = z
  .object({
    title: z.string().optional(),
    task: z.string().min(1),
    acceptance: z.string().nullable().optional(),
    risk: z.string().min(1).optional(),
    tier: z.string().min(1).optional(),
    kind: z.string().min(1).optional(),
    capturedAt: z.number().optional(),
    rowId: z.string().optional(),
    rowStatus: z.string().optional(),
  })
  .loose();

function validateJobBrief(value) {
  const parsed = JobBriefSchema.safeParse(value);
  if (parsed.success) return { ok: true, value: parsed.data, errors: [], pretty: "" };
  const pretty = typeof z.prettifyError === "function" ? z.prettifyError(parsed.error) : parsed.error.message;
  const errors = String(pretty || "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  return { ok: false, value: null, errors, pretty };
}

/* Deterministic preflight verdict shape. Additive/loose so extra diagnostic
 * fields never invalidate a verdict. */
const PreflightSchema = z
  .object({
    ok: z.boolean(),
    checkedAt: z.string().optional(),
    worktree: z.string().optional(),
    cwdMatchesFeature: z.boolean().optional(),
    branch: z.string().nullable().optional(),
    expectedBranch: z.string().nullable().optional(),
    headSha: z.string().nullable().optional(),
    mainSha: z.string().nullable().optional(),
    ahead: z.number().optional(),
    behind: z.number().optional(),
    clean: z.boolean().optional(),
    docsArePlaceholders: z.boolean().optional(),
    harnessFresh: z.boolean().optional(),
    leaseHolder: z.string().nullable().optional(),
    preRepairSha: z.string().nullable().optional(),
    postRepairSha: z.string().nullable().optional(),
    baseSha: z.string().nullable().optional(),
    repairs: z.array(z.any()).optional(),
    failures: z
      .array(z.object({ code: z.string(), message: z.string() }).loose())
      .optional(),
    code: z.string().optional(),
    reason: z.string().nullable().optional(),
  })
  .loose();

function deepFreeze(obj) {
  if (!obj || typeof obj !== "object") return obj;
  for (const value of Object.values(obj)) deepFreeze(value);
  return Object.freeze(obj);
}

const WORKER_RESULT_SCHEMA = deepFreeze(buildWorkerResultJsonSchema());

function validateWorkerResult(value) {
  if (value == null || typeof value !== "object" || Array.isArray(value)) {
    return { ok: false, value: null, errors: ["finish payload is missing or not an object"], pretty: "" };
  }
  const parsed = WorkerResultSchema.safeParse(value);
  if (parsed.success) return { ok: true, value: parsed.data, errors: [], pretty: "" };
  const pretty = typeof z.prettifyError === "function" ? z.prettifyError(parsed.error) : parsed.error.message;
  const errors = String(pretty || "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  return { ok: false, value: null, errors, pretty };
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
  WorkerResultSchema,
  WORKER_RESULT_SCHEMA,
  validateWorkerResult,
  buildWorkerResultJsonSchema,
  JobBriefSchema,
  validateJobBrief,
  PreflightSchema,
};
