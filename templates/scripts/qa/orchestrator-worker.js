"use strict";
/*
 * orchestrator-worker — one bounded runtime worker for an admitted orchestrator
 * job (F-099 Phase 5b).
 *
 * The planning half (`workerPlan`, `workerPrompt`) is pure: the caller injects
 * the runtime choice, capacity verdict, lease and worktree, so decisions are
 * testable with no process, clock or filesystem. The execution half
 * (`runWorker`) spawns exactly one runtime (argv array, never a shell string)
 * and classifies the attempt.
 *
 * Both halves reuse `runtime-invocation-lib.js` (the F-092 Phase 5a contract)
 * and `orchestrator-lib.js`. There is no second invocation shape and no second
 * scheduler: an admitted job can run on `opencode` or `agy`, and `auto` is the
 * only consent to one quota/funds failover.
 */

const { spawn } = require("child_process");
const runtimeLib = require("./runtime-invocation-lib");

const WORKER_TIMEOUT_MS = 45 * 60 * 1000;
const MAX_OUTPUT = 64 * 1024;

const WORKER_RESULT_SCHEMA = Object.freeze({
  $schema: "https://json-schema.org/draft/2020-12/schema",
  type: "object",
  additionalProperties: false,
  required: ["result", "files_changed", "evidence", "deferred_risks"],
  properties: {
    result: { type: "string", enum: ["ready", "blocked"] },
    files_changed: { type: "array", items: { type: "string" } },
    evidence: { type: "string" },
    deferred_risks: { type: "array", items: { type: "string" } },
  },
});

function tail(text) {
  return String(text || "").slice(-MAX_OUTPUT);
}

/* Bounded reproduce-first prompt. It carries the feature docs, the declared
 * write surface and the finish schema, and repeats the human-approval boundary
 * so a worker never lands on its own. */
function workerPrompt(job) {
  const feature = String((job && job.feature) || "").toUpperCase() || "feature";
  const slug = feature.toLowerCase();
  const owned = Array.isArray(job && job.owned) && job.owned.length ? job.owned.join(", ") : "(none declared)";
  return [
    `You are the bounded builder for orchestrator job ${(job && job.id) || `${feature}:implement`} (${feature}).`,
    `Read the feature docs under .agents/features/${slug}/ (intent, scope, plan, tests) and .agents/handoffs/${feature}.md before changing code.`,
    `Work only inside this worktree. Write only within: ${owned}. Never touch other features' files, the board, secrets, CI workflows or .agents/heal.json.`,
    "Reproduce the gap with a failing test first, make the smallest change that turns it green, then run the scoped gate.",
    "Do not merge, push or land: the single lander owns main and finalize.",
    'Finish with JSON: {result: "ready"|"blocked", files_changed: string[], evidence: string, deferred_risks: string[]}.',
  ].join("\n");
}

/* Pure admission for one already-queued job. Returns a refusal code rather than
 * spawning when the flag state, job state, runtime, capacity or lease is wrong. */
function workerPlan(job, ctx = {}) {
  if (!job) return { ok: false, code: "not_found", reason: "no job" };
  // `work` claims admitted -> running before spawning. It passes `claimed` so
  // the worker accepts that already-owned running job; any other state refusal
  // stays in force.
  if (job.state !== "admitted" && !(ctx.claimed === true && job.state === "running")) {
    return { ok: false, code: "not_admitted", reason: `job ${job.id} is ${job.state}, not admitted` };
  }
  if (job.readOnly === true || job.worker === "scout") {
    return { ok: false, code: "read_only", reason: "a read-only scout job has no runtime worker" };
  }

  let choice;
  try {
    choice = runtimeLib.resolveRepairRuntime(ctx.runtime || job.runtime || "opencode", ctx.policy);
  } catch (err) {
    return { ok: false, code: "invalid_runtime", reason: err.message };
  }

  const capacity = ctx.capacity || { ok: true, reasons: [] };
  if (!capacity.ok) {
    return { ok: false, code: "capacity", reason: (capacity.reasons && capacity.reasons[0]) || "capacity envelope exhausted" };
  }
  if (ctx.lease && ctx.lease.held && ctx.lease.holder !== job.id) {
    return { ok: false, code: "lease_held", reason: `worker lease held by ${ctx.lease.holder}` };
  }

  const worktree = ctx.worktree || job.worktree || null;
  if (!worktree) {
    return { ok: false, code: "no_worktree", reason: "no worktree to run in" };
  }

  const runtime = choice.order[0];
  const prompt = workerPrompt(job);
  const invocation = runtimeLib.buildRepairInvocation(runtime, {
    prompt,
    model: ctx.model,
    schemaPath: runtime === "agy" ? ctx.schemaPath : undefined,
    bin: ctx.bins && ctx.bins[runtime],
  });
  return {
    ok: true,
    code: "ok",
    reason: null,
    runtime,
    order: choice.order,
    failover: choice.failover,
    invocation,
    worktree,
    prompt,
    surface: ctx.surface || "headless",
  };
}

/* Spawn one argv array. No shell, bounded output, timeout + optional abort poll. */
function executeCommand(argv, opts = {}) {
  return new Promise((resolve) => {
    const started = Date.now();
    const timeoutMs = Math.max(1000, Number(opts.timeoutMs) || WORKER_TIMEOUT_MS);
    const pollMs = Math.max(500, Number(opts.pollMs) || 2000);
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let aborted = false;
    let settled = false;
    let timer = null;
    let poll = null;
    let child;
    try {
      child = spawn(argv[0], argv.slice(1), {
        cwd: opts.root,
        env: { ...process.env, ...(opts.env || {}), AGENT_HARNESS_ORCHESTRATOR_WORKER: "1" },
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (err) {
      resolve({ ok: false, exit_code: null, signal: null, timed_out: false, aborted: false, error: err.message, stdout: "", stderr: "", duration_ms: 0 });
      return;
    }
    const finish = (code, signal, error) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (poll) clearInterval(poll);
      resolve({
        ok: code === 0 && !timedOut && !aborted && !error,
        exit_code: code,
        signal: signal || null,
        timed_out: timedOut,
        aborted,
        error: error ? error.message : null,
        stdout: tail(stdout),
        stderr: tail(stderr),
        duration_ms: Date.now() - started,
      });
    };
    const kill = (signal) => {
      try {
        child.kill(signal);
      } catch (_) {
        /* already gone */
      }
    };
    child.stdout.on("data", (chunk) => {
      stdout = tail(stdout + chunk.toString());
    });
    child.stderr.on("data", (chunk) => {
      stderr = tail(stderr + chunk.toString());
    });
    child.on("error", (err) => finish(null, null, err));
    child.on("close", (code, signal) => finish(code, signal, null));
    timer = setTimeout(() => {
      timedOut = true;
      kill("SIGKILL");
    }, timeoutMs);
    if (typeof opts.shouldAbort === "function") {
      poll = setInterval(() => {
        if (aborted) return;
        if (opts.shouldAbort()) {
          aborted = true;
          kill("SIGTERM");
          setTimeout(() => kill("SIGKILL"), 2000);
        }
      }, pollMs);
    }
  });
}

/*
 * Run one admitted job through the resolved runtime order. Returns the attempt
 * record regardless of outcome — the caller owns the journal transition. A
 * quota/funds stop may hop to the next runtime only when the operator asked for
 * `auto`; every other failure ends the attempt so a provider is never swapped
 * silently.
 */
async function runWorker(root, job, opts = {}) {
  const plan = workerPlan(job, { ...opts, worktree: opts.worktree || job.worktree || root });
  if (!plan.ok) return { refused: plan.reason, code: plan.code, job, attempts: [] };

  const execute = typeof opts.execute === "function" ? opts.execute : executeCommand;
  const attempts = [];
  let previousRuntime = null;
  let final = null;

  for (const runtime of plan.order) {
    if (typeof opts.shouldAbort === "function" && opts.shouldAbort()) {
      return { refused: "kill switch is engaged", code: "aborted", job, attempts };
    }
    const invocation = runtimeLib.buildRepairInvocation(runtime, {
      prompt: plan.prompt,
      model: opts.model,
      schemaPath: runtime === "agy" ? opts.schemaPath : undefined,
      bin: opts.bins && opts.bins[runtime],
    });
    const started = Date.now();
    const result = await execute([invocation.bin, ...invocation.args], {
      root: plan.worktree,
      timeoutMs: opts.timeoutMs || WORKER_TIMEOUT_MS,
      pollMs: opts.pollMs,
      shouldAbort: opts.shouldAbort,
    });
    const classified = runtimeLib.classifyRepairResult(result);
    const attempt = {
      id: `worker-${job.id || "job"}-${runtime}-${started}`,
      runtime,
      surface: plan.surface,
      argv_label: invocation.label,
      argv: invocation.args.map((arg) => (arg === plan.prompt ? "<prompt>" : arg)),
      started_at: new Date(started).toISOString(),
      finished_at: new Date(started + (result.duration_ms || 0)).toISOString(),
      ok: classified.ok,
      exit_code: result.exit_code,
      timed_out: Boolean(result.timed_out),
      aborted: Boolean(result.aborted),
      duration_ms: result.duration_ms == null ? null : result.duration_ms,
      reason: classified.reason,
      failover_from: previousRuntime,
      agent_result: runtimeLib.parseRepairAgentResult(runtime, result.stdout),
    };
    attempts.push(attempt);

    const hop = !classified.ok && classified.quota && plan.failover && runtime !== plan.order[plan.order.length - 1];
    if (hop) {
      previousRuntime = runtime;
      continue;
    }
    final = attempt;
    break;
  }

  if (!final) {
    return { refused: `no runtime produced a result (${plan.order.join(", ")})`, code: "no_result", job, attempts };
  }
  return {
    job,
    runtime: final.runtime,
    surface: plan.surface,
    attempts,
    final,
    ok: final.ok,
    refused: null,
  };
}

module.exports = {
  WORKER_TIMEOUT_MS,
  WORKER_RESULT_SCHEMA,
  workerPrompt,
  workerPlan,
  executeCommand,
  runWorker,
};
