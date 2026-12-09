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
const lib = require("./orchestrator-lib");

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

/* Each design step authors exactly one artifact. The persona names match the
 * dispatch contract, so a headless worker is scoped the same way the operator
 * would scope a manual dispatch. */
const DESIGN_STEP_DOCS = Object.freeze({
  product: { rel: "intent.md", what: "the actor, need, outcome and acceptance criteria" },
  scope: { rel: "scope.md", what: "the technical constraints and blast radius" },
  plan: { rel: "plan.md", what: "the value-first sequence and the owned write surface" },
  qa: { rel: null, what: "the per-change coverage plan and test budget" },
});

function designStepsFor(job) {
  const steps = job && Array.isArray(job.steps) && job.steps.length ? job.steps : lib.designSteps(job && job.risk);
  return steps;
}

/* The step the job is currently authoring. A job without a step pointer starts
 * at the first step; an exhausted pointer returns null (nothing left to write). */
function designStep(job) {
  const steps = designStepsFor(job);
  const index = Math.max(0, Math.min(Number(job && job.step) || 0, steps.length));
  return index < steps.length ? steps[index] : null;
}

function designArtifactPath(job, step) {
  const feature = String((job && job.feature) || "").toUpperCase() || "FEATURE";
  if (step === "qa") return `.agents/qa-plans/${feature}.md`;
  const doc = DESIGN_STEP_DOCS[step];
  return `.agents/features/${feature.toLowerCase()}/${doc ? doc.rel : "intent.md"}`;
}

/* A design prompt is phase-scoped: one persona, one artifact, no code. */
function designPrompt(job, step) {
  const feature = String((job && job.feature) || "").toUpperCase() || "feature";
  const slug = feature.toLowerCase();
  const persona = lib.designPersona(step);
  const artifact = designArtifactPath(job, step);
  const what = (DESIGN_STEP_DOCS[step] || DESIGN_STEP_DOCS.product).what;
  return [
    `You are the ${persona} preparing ${feature} for implementation.`,
    `Read the existing docs under .agents/features/${slug}/ and .agents/handoffs/${feature}.md first.`,
    `Author only ${artifact}: ${what}. Keep every section the gate checks, and no placeholders.`,
    `Write only .agents/features/${slug}/**, .agents/qa-plans/${feature}.md and .agents/handoffs/${feature}.md. Never touch code, tests, the board, secrets or CI.`,
    "Do not create jobs, admit work, merge, push or land.",
    'Finish with JSON: {result: "ready"|"blocked", files_changed: string[], evidence: string, deferred_risks: string[]}.',
  ].join("\n");
}

/* Verification is deterministic: the declared gate, not a model, decides. The
 * verifier may write evidence to the handoff and nothing else. */
function verifyPrompt(job) {
  const feature = String((job && job.feature) || "").toUpperCase() || "feature";
  return [
    `You are the independent verifier for ${feature} (orchestrator job ${job && job.id}).`,
    `Run the declared gate: ${(job && job.gate) || "test:quick"}.`,
    `Record the exact command and result in .agents/handoffs/${feature}.md. Do not edit product code or tests.`,
    'Finish with JSON: {result: "ready"|"blocked", files_changed: string[], evidence: string, deferred_risks: string[]}.',
  ].join("\n");
}

/* Bounded reproduce-first prompt. It carries the feature docs, the declared
 * write surface and the finish schema, and repeats the human-approval boundary
 * so a worker never lands on its own. */
function workerPrompt(job) {
  if (lib.isDesign(job)) {
    const step = designStep(job);
    if (!step) return designPrompt(job, "product");
    return designPrompt(job, step);
  }
  if (job && job.phase === "verify") return verifyPrompt(job);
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
  const design = lib.isDesign(job);
  const step = design ? designStep(job) : null;
  if (design && !step) {
    return { ok: false, code: "no_step", reason: `design job ${job.id} has no step left to author` };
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
  const agent = design ? lib.designPersona(step) : ctx.agent || undefined;
  const invocation = runtimeLib.buildRepairInvocation(runtime, {
    prompt,
    model: ctx.model,
    agent,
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
    agent: agent || null,
    step: step || null,
    phase: job.phase || null,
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
      agent: plan.agent || undefined,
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

/* Deterministic verification: the declared gate command decides, never a model
 * claim. Returns the same attempt record shape as a runtime attempt. */
function verifyInvocation(job) {
  const gate = String((job && job.gate) || "test:quick");
  return { bin: "npm", args: ["run", gate], label: `npm run ${gate}` };
}

async function runVerify(root, job, opts = {}) {
  const execute = typeof opts.execute === "function" ? opts.execute : executeCommand;
  const invocation = verifyInvocation(job);
  const started = Date.now();
  const result = await execute([invocation.bin, ...invocation.args], {
    root: opts.worktree || (job && job.worktree) || root,
    timeoutMs: opts.timeoutMs || WORKER_TIMEOUT_MS,
    pollMs: opts.pollMs,
    shouldAbort: opts.shouldAbort,
  });
  const attempt = {
    id: `verify-${job && job.id}-${started}`,
    runtime: "local",
    surface: "deterministic",
    argv_label: invocation.label,
    argv: invocation.args,
    started_at: new Date(started).toISOString(),
    finished_at: new Date(started + (result.duration_ms || 0)).toISOString(),
    ok: Boolean(result.ok),
    exit_code: result.exit_code,
    timed_out: Boolean(result.timed_out),
    aborted: Boolean(result.aborted),
    duration_ms: result.duration_ms == null ? null : result.duration_ms,
    reason: result.ok ? "gate green" : `gate failed (exit ${result.exit_code == null ? "?" : result.exit_code})`,
    gate: job && job.gate ? job.gate : "test:quick",
  };
  return { ok: Boolean(result.ok), job, attempts: [attempt], final: attempt };
}

module.exports = {
  WORKER_TIMEOUT_MS,
  WORKER_RESULT_SCHEMA,
  DESIGN_STEP_DOCS,
  designStepsFor,
  designStep,
  designArtifactPath,
  designPrompt,
  verifyPrompt,
  verifyInvocation,
  workerPrompt,
  workerPlan,
  executeCommand,
  runWorker,
  runVerify,
};
