"use strict";
/*
 * orchestrator-worker — one bounded runtime worker for an admitted orchestrator
 * job (F-099 Phase 5b).
 *
 * The planning half (`workerPlan`, `workerPrompt`) is pure: the caller injects
 * the runtime choice, capacity verdict, lease and worktree, so decisions are
 * testable with no process, clock or filesystem. The execution half
 * (`runWorker`) spawns exactly one runtime (argv array, never a shell string)
 * and classifies the transport attempt. The deterministic verifier in
 * `orchestrator-verify.js` is the sole ready oracle; the structured finish
 * payload is validated with vendored Zod but remains advisory.
 */

const { spawn } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const runtimeLib = require("./runtime-invocation-lib");
const lib = require("./orchestrator-lib");
const preflight = require("./orchestrator-preflight");
const workerAdapter = require("./worker-adapter");

const WORKER_TIMEOUT_MS = 45 * 60 * 1000;
const WORKER_STALL_TIMEOUT_MS = 8 * 60 * 1000;
const MAX_OUTPUT = 64 * 1024;
const MAX_GATE_TAIL_LINES = 120;

const WORKER_RESULT_SCHEMA = runtimeLib.WORKER_RESULT_SCHEMA;

/* The production schema path for agy --json-schema. Written to a per-user temp
 * location so the target worktree never gains an untracked provider file. */
function defaultWorkerSchemaPath() {
  return path.join(os.tmpdir(), "agent-harness", "worker-result.schema.json");
}

function ensureWorkerResultSchemaFile(file = defaultWorkerSchemaPath()) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(WORKER_RESULT_SCHEMA, null, 2) + "\n", "utf8");
  return file;
}

function tail(text) {
  return String(text || "").slice(-MAX_OUTPUT);
}

function tailLines(text, limit = MAX_GATE_TAIL_LINES) {
  const lines = String(text || "").split(/\r?\n/);
  return lines.slice(-limit).join("\n").slice(-MAX_OUTPUT);
}

/* Each design step authors its artifact(s). The persona names match the
 * dispatch contract, so a headless worker is scoped the same way the operator
 * would scope a manual dispatch. */
const DESIGN_STEP_DOCS = Object.freeze({
  product: { rel: "intent.md", what: "the actor, need, outcome and acceptance criteria" },
  diagnose: { rel: "diagnosis.md", what: "the falsified diagnosis with candidates, evidence and oracle" },
  scope: { rel: "scope.md", what: "the technical constraints and blast radius" },
  plan: { rel: "plan.md", what: "the value-first sequence and the structured ## Owned files surface" },
  qa: { rel: null, what: "the per-change coverage plan and test budget" },
  spec: { rel: null, what: "intent.md, plan.md with ## Owned files, and the QA plan in one session" },
});

function designStepsFor(job) {
  const steps =
    job && Array.isArray(job.steps) && job.steps.length
      ? job.steps
      : lib.designSteps(job && job.risk, {
          kind: job && (job.kind || job.brief?.kind),
          tier: job && (job.tier || job.brief?.tier),
        });
  return steps;
}

function designStep(job) {
  const steps = designStepsFor(job);
  const index = Math.max(0, Math.min(Number(job && job.step) || 0, steps.length));
  return index < steps.length ? steps[index] : null;
}

function designArtifactPath(job, step) {
  const feature = String((job && job.feature) || "").toUpperCase() || "FEATURE";
  if (step === "qa") return `.agents/qa-plans/${feature}.md`;
  const doc = DESIGN_STEP_DOCS[step];
  if (step === "spec") return `.agents/features/${feature.toLowerCase()}/`;
  return `.agents/features/${feature.toLowerCase()}/${doc ? doc.rel : "intent.md"}`;
}

function contextPack(job, opts = {}) {
  const feature = String((job && job.feature) || "").toUpperCase() || "feature";
  const slug = feature.toLowerCase();
  const lines = [];
  const brief = job && job.brief;
  if (brief && typeof brief === "object") {
    lines.push(`Brief for ${feature}:`);
    if (brief.title) lines.push(`Title: ${brief.title}`);
    if (brief.task) lines.push(`Task: ${brief.task}`);
    if (brief.acceptance) lines.push(`Acceptance/evidence: ${brief.acceptance}`);
    lines.push(`Risk: ${brief.risk || job.risk || "low"} · Tier: ${brief.tier || job.tier || "T1"} · Kind: ${brief.kind || job.kind || "feature"}`);
  } else if (job && (job.task || job.title)) {
    lines.push(`Brief: ${[job.title, job.task].filter(Boolean).join(" — ")}`);
  }
  const owned = Array.isArray(job && job.owned) && job.owned.length ? job.owned.join(", ") : "(none declared)";
  lines.push(`Owned write surface: ${owned}`);
  if (job && job.baseSha) lines.push(`Base SHA: ${job.baseSha}`);
  if (opts.worktree) lines.push(`Worktree: ${opts.worktree}`);
  if (job && Array.isArray(job.answers) && job.answers.length) {
    const last = job.answers[job.answers.length - 1];
    if (last && last.answer) lines.push(`Operator answer: ${last.answer}`);
  }
  lines.push(
    `Read .agents/features/${slug}/ and .agents/handoffs/${feature}.md before writing.`,
    "Unattended ambiguity policy: inspect existing code/tests/.agents/memory first; for low-risk reversible ambiguity choose the simplest reversible behavior and record it under ## Assumptions in intent.md; emit needs_input only for a missing/contradictory objective, a high-risk irreversible choice, or a missing external secret, with non-empty blocker.attempted."
  );
  return lines.join("\n");
}

function schemaLine() {
  return 'Finish with JSON: {result: "ready"|"blocked"|"needs_input", files_changed: string[], evidence: string, assumptions?: string[], deferred_risks: string[], blocker?: {kind, question, attempted: string[]}, tests_run?: [{cmd, ok}]}.';
}

function designPrompt(job, step) {
  const feature = String((job && job.feature) || "").toUpperCase() || "feature";
  const slug = feature.toLowerCase();
  const persona = lib.designPersona(step);
  if (step === "spec") return specPrompt(job);
  if (step === "diagnose") return diagnosePrompt(job);
  const artifact = designArtifactPath(job, step);
  const what = (DESIGN_STEP_DOCS[step] || DESIGN_STEP_DOCS.product).what;
  return [
    `You are the ${persona} preparing ${feature} for implementation.`,
    contextPack(job),
    `Author only ${artifact}: ${what}. Keep every section the gate checks, and no placeholders.`,
    `Write only .agents/features/${slug}/**, .agents/qa-plans/${feature}.md and .agents/handoffs/${feature}.md. Never touch code, tests, the board, secrets or CI.`,
    "Do not create jobs, admit work, merge, push or land.",
    schemaLine(),
  ].join("\n");
}

function specPrompt(job) {
  const feature = String((job && job.feature) || "").toUpperCase() || "feature";
  const slug = feature.toLowerCase();
  return [
    `You are the consolidated spec author (planner + product-manager contract) for low-risk ${feature}.`,
    contextPack(job),
    `Author all three design artifacts in one session: .agents/features/${slug}/intent.md (actor, need, outcome, acceptance criteria, ## Assumptions when needed), .agents/features/${slug}/plan.md (value-first sequence, ## Owned files with repo-relative paths/globs, product concepts applied), and .agents/qa-plans/${feature}.md (coverage map intersecting owned files, parallel-surface audit, test budget, oracle & owner, self-check).`,
    `Write only .agents/features/${slug}/**, .agents/qa-plans/${feature}.md and .agents/handoffs/${feature}.md. Keep every gate-required section, no placeholders.`,
    "Never touch code, tests, the board, secrets or CI. Do not create jobs, admit work, merge, push or land.",
    schemaLine(),
  ].join("\n");
}

function diagnosePrompt(job) {
  const feature = String((job && job.feature) || "").toUpperCase() || "feature";
  const slug = feature.toLowerCase();
  return [
    `You are the diagnostics-expert for ${feature} (${(job && (job.kind || job.brief?.kind)) || "bug"}).`,
    contextPack(job),
    `Inspect the workspace and author only .agents/features/${slug}/diagnosis.md (and the handoff). It must satisfy test:diagnosis: observed vs expected, evidence table, at least two candidate causes each with a discriminating test, ruled-out causes, falsification reviewer + alternative + outcome, and a red→green outcome oracle. Update meta.json status if needed.`,
    `Write only .agents/features/${slug}/**. Never touch code, tests, the board, secrets or CI. Reproduce first; do not land.`,
    schemaLine(),
  ].join("\n");
}

function verifyPrompt(job) {
  const feature = String((job && job.feature) || "").toUpperCase() || "feature";
  return [
    `You are the independent verifier for ${feature} (orchestrator job ${job && job.id}).`,
    contextPack(job),
    `Run the declared gate: ${(job && job.gate) || "test:quick"}.`,
    `Record the exact command and result in .agents/handoffs/${feature}.md. Do not edit product code or tests.`,
    schemaLine(),
  ].join("\n");
}

function workerPrompt(job, opts = {}) {
  if (lib.isDesign(job)) {
    const step = designStep(job);
    if (!step) return designPrompt(job, "product");
    return designPrompt(job, step);
  }
  if (job && job.phase === "verify") return verifyPrompt(job);
  const feature = String((job && job.feature) || "").toUpperCase() || "feature";
  const slug = feature.toLowerCase();
  return [
    `You are the bounded builder for orchestrator job ${(job && job.id) || `${feature}:implement`} (${feature}).`,
    contextPack(job, opts),
    `Read the feature docs under .agents/features/${slug}/ (intent, scope, plan, tests) and .agents/handoffs/${feature}.md before changing code.`,
    `Work only inside this worktree. Write only within: ${(Array.isArray(job && job.owned) && job.owned.length ? job.owned.join(", ") : "(none declared)")}. Never touch other features' files, the board, secrets, CI workflows or .agents/heal.json.`,
    "Reproduce the gap with a failing test first, make the smallest change that turns it green, then run the scoped gate.",
    "Do not merge, push or land: the single lander owns main and finalize.",
    schemaLine(),
  ].join("\n");
}

function repairPrompt(job, opts = {}) {
  const base = workerPrompt(job, opts);
  const lines = [base, "", "REPAIR TURN — the deterministic verifier or gate rejected the previous attempt."];
  if (opts.verifier && Array.isArray(opts.verifier.failures) && opts.verifier.failures.length) {
    lines.push("Fix every verifier failure below; keep earlier valid content:");
    for (const f of opts.verifier.failures) {
      lines.push(`- [${f.code || "verify"}]${f.path ? ` ${f.path}` : ""}${f.section ? ` (${f.section})` : ""}: ${f.message || ""}${f.hint ? ` — ${f.hint}` : ""}`);
    }
  }
  if (opts.prettyError) {
    lines.push("Structured finish payload error (advisory, fix if easy):");
    lines.push(String(opts.prettyError));
  }
  if (opts.gateFailure) {
    lines.push(`Gate ${opts.gateCommand || "verify"} failed. Failure tail:`);
    lines.push(String(opts.gateFailure).slice(-4000));
  }
  if (opts.priorDiffHash) {
    lines.push(`Previous diff hash ${opts.priorDiffHash} is unchanged; you MUST produce a new diff.`);
  }
  lines.push("Stay inside the owned write surface. Do not weaken or delete tests.");
  return lines.join("\n");
}

/* Pure admission for one already-queued job. Returns a refusal code rather than
 * spawning when the flag state, job state, runtime, capacity or lease is wrong. */
function workerPlan(job, ctx = {}) {
  if (!job) return { ok: false, code: "not_found", reason: "no job" };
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
  const prompt = ctx.prompt || (ctx.repair ? repairPrompt(job, ctx.repair) : workerPrompt(job, { worktree }));
  const agent = design ? lib.designPersona(step) : ctx.agent || undefined;
  const invocation = workerAdapter.buildInvocation(runtime, {
    prompt,
    model: ctx.model,
    agent,
    sessionId: ctx.sessionId || job.sessionId || undefined,
    schemaPath: runtime === "agy" ? ctx.schemaPath || defaultWorkerSchemaPath() : undefined,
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

function latestMtimeMs(root) {
  if (!root) return 0;
  let latest = 0;
  const skip = new Set([".git", "node_modules", ".serve"]);
  const stack = [root];
  let seen = 0;
  while (stack.length && seen < 4000) {
    const dir = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (_) {
      continue;
    }
    for (const entry of entries) {
      if (skip.has(entry.name)) continue;
      const abs = path.join(dir, entry.name);
      try {
        const st = fs.statSync(abs);
        if (st.mtimeMs > latest) latest = st.mtimeMs;
        if (entry.isDirectory()) stack.push(abs);
        seen++;
      } catch (_) {
        /* raced/removed */
      }
    }
  }
  return latest;
}

/* Spawn one argv array. No shell, bounded output, process-group kill, timeout
 * and an inactivity stall watchdog. */
function executeCommand(argv, opts = {}) {
  return new Promise((resolve) => {
    const started = Date.now();
    const timeoutMs =
      opts.timeoutMs != null ? Math.max(50, Number(opts.timeoutMs) || 0) : WORKER_TIMEOUT_MS;
    const stallTimeoutMs =
      opts.stallTimeoutMs != null
        ? Math.max(50, Number(opts.stallTimeoutMs) || 0)
        : opts.stallTimeoutMs === 0
          ? 0
          : WORKER_STALL_TIMEOUT_MS;
    const pollMs = opts.pollMs != null ? Math.max(25, Number(opts.pollMs) || 0) : 2000;
    const killGraceMs = opts.killGraceMs != null ? Math.max(10, Number(opts.killGraceMs) || 0) : 3000;
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let stalled = false;
    let aborted = false;
    let settled = false;
    let terminating = false;
    let timer = null;
    let poll = null;
    let killTimer = null;
    let child;
    let lastActivity = Date.now();
    let lastMtime = opts.root ? latestMtimeMs(opts.root) : 0;
    const env = {
      ...process.env,
      ...(opts.env || {}),
      AGENT_HARNESS_ORCHESTRATOR_WORKER: "1",
    };
    try {
      child = spawn(argv[0], argv.slice(1), {
        cwd: opts.root,
        env,
        stdio: ["ignore", "pipe", "pipe"],
        detached: process.platform !== "win32",
      });
    } catch (err) {
      resolve({
        ok: false,
        exit_code: null,
        signal: null,
        timed_out: false,
        stalled: false,
        aborted: false,
        error: err.message,
        stdout: "",
        stderr: "",
        duration_ms: 0,
      });
      return;
    }
    const finish = (code, signal, error) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (poll) clearInterval(poll);
      if (killTimer) clearTimeout(killTimer);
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
      });
    };
    const kill = (signal) => {
      try {
        if (process.platform !== "win32" && child.pid) {
          process.kill(-child.pid, signal);
        } else {
          child.kill(signal);
        }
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
    const activity = () => {
      lastActivity = Date.now();
    };
    child.stdout.on("data", (chunk) => {
      activity();
      stdout = tail(stdout + chunk.toString());
    });
    child.stderr.on("data", (chunk) => {
      activity();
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
      if (opts.root) {
        const mtime = latestMtimeMs(opts.root);
        if (mtime > lastMtime) {
          lastMtime = mtime;
          activity();
        }
      }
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
  });
}

/*
 * Run one admitted job through the resolved runtime order. Returns the transport
 * attempt record regardless of outcome — the caller owns the verifier and the
 * journal transition. A quota/funds stop may hop to the next runtime only when
 * the operator asked for `auto`; every other failure ends the attempt so a
 * provider is never swapped silently.
 */
async function runWorker(root, job, opts = {}) {
  const plan = workerPlan(job, {
    ...opts,
    worktree: opts.worktree || job.worktree || root,
  });
  if (!plan.ok) return { refused: plan.reason, code: plan.code, job, attempts: [] };

  const attempts = [];
  let previousRuntime = null;
  let final = null;

  for (const runtime of plan.order) {
    if (typeof opts.shouldAbort === "function" && opts.shouldAbort()) {
      return { refused: "kill switch is engaged", code: "aborted", job, attempts };
    }
    const schemaPath =
      runtime === "agy" ? opts.schemaPath || ensureWorkerResultSchemaFile() : undefined;
    const invocation = workerAdapter.buildInvocation(runtime, {
      prompt: plan.prompt,
      model: opts.model,
      agent: plan.agent || undefined,
      sessionId: opts.sessionId || job.sessionId || undefined,
      schemaPath,
      bin: opts.bins && opts.bins[runtime],
    });
    const started = Date.now();
    const runOpts = {
      root: plan.worktree,
      timeoutMs: opts.timeoutMs || WORKER_TIMEOUT_MS,
      stallTimeoutMs: opts.stallTimeoutMs,
      pollMs: opts.pollMs,
      killGraceMs: opts.killGraceMs,
      shouldAbort: opts.shouldAbort,
      env: {
        ...preflight.workerEnv(job, { worktree: plan.worktree, unattended: opts.unattended }),
        ...(opts.env || {}),
      },
    };
    const result =
      typeof opts.execute === "function"
        ? await opts.execute([invocation.bin, ...invocation.args], runOpts)
        : await workerAdapter.runStreaming(invocation, runOpts);
    const classified = runtimeLib.classifyRepairResult(result);
    const parsedStream = Array.isArray(result.events)
      ? result
      : workerAdapter.parseTranscript(runtime, result.stdout);
    const rawAgentResult =
      runtimeLib.parseRepairAgentResult(runtime, result.stdout) ||
      (parsedStream && parsedStream.agentResult) ||
      null;
    const resultValidation = runtimeLib.validateWorkerResult(rawAgentResult);
    const reason = result.stalled
      ? "stalled (no activity)"
      : result.timed_out
        ? "timeout"
        : classified.reason;
    const attempt = {
      id: `worker-${job.id || "job"}-${runtime}-${started}`,
      runtime,
      surface: plan.surface,
      argv_label: invocation.label,
      argv: invocation.args.map((arg) => (arg === plan.prompt ? "<prompt>" : arg)),
      started_at: new Date(started).toISOString(),
      finished_at: new Date(started + (result.duration_ms || 0)).toISOString(),
      ok: classified.ok && !result.stalled,
      transport_ok: classified.ok,
      exit_code: result.exit_code,
      timed_out: Boolean(result.timed_out),
      stalled: Boolean(result.stalled),
      aborted: Boolean(result.aborted),
      duration_ms: result.duration_ms == null ? null : result.duration_ms,
      reason,
      quota: Boolean(classified.quota),
      technical: Boolean(classified.technical),
      outcome: classified.outcome,
      failover_from: previousRuntime,
      agent_result: rawAgentResult,
      worker_result: resultValidation.ok ? resultValidation.value : null,
      result_validation: { ok: resultValidation.ok, errors: resultValidation.errors, pretty: resultValidation.pretty },
      session_id: (parsedStream && parsedStream.sessionID) || null,
      tokens: (parsedStream && parsedStream.tokens) || null,
      cost: parsedStream && parsedStream.cost != null ? parsedStream.cost : null,
      tools: (parsedStream && parsedStream.tools) || [],
    };
    attempts.push(attempt);

    const hop =
      !classified.ok &&
      classified.quota &&
      plan.failover &&
      runtime !== plan.order[plan.order.length - 1];
    if (hop) {
      previousRuntime = runtime;
      continue;
    }
    final = attempt;
    break;
  }

  if (!final) {
    return {
      refused: `no runtime produced a result (${plan.order.join(", ")})`,
      code: "no_result",
      job,
      attempts,
    };
  }
  return {
    job,
    runtime: final.runtime,
    surface: plan.surface,
    attempts,
    final,
    ok: final.ok,
    transportOk: final.transport_ok,
    classified: {
      ok: Boolean(final.transport_ok && !final.stalled),
      outcome: final.outcome || (final.ok ? "passed" : "failed"),
      quota: Boolean(final.quota),
      technical: Boolean(final.technical),
      reason: final.reason,
    },
    agentResult: final.worker_result || final.agent_result || null,
    sessionId: final.session_id || null,
    tokens: final.tokens || null,
    cost: final.cost != null ? final.cost : null,
    tools: final.tools || [],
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
    env: {
      ...preflight.workerEnv(job, {
        worktree: opts.worktree || (job && job.worktree) || root,
        unattended: opts.unattended,
      }),
      ...(opts.env || {}),
    },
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
    output_tail: tailLines([result.stderr, result.stdout].filter(Boolean).join("\n")),
    stdout_tail: tailLines(result.stdout),
    stderr_tail: tailLines(result.stderr),
  };
  return {
    ok: Boolean(result.ok),
    job,
    attempts: [attempt],
    final: attempt,
    outputTail: attempt.output_tail,
  };
}

module.exports = {
  WORKER_TIMEOUT_MS,
  WORKER_STALL_TIMEOUT_MS,
  WORKER_RESULT_SCHEMA,
  defaultWorkerSchemaPath,
  ensureWorkerResultSchemaFile,
  DESIGN_STEP_DOCS,
  designStepsFor,
  designStep,
  designArtifactPath,
  contextPack,
  designPrompt,
  specPrompt,
  diagnosePrompt,
  verifyPrompt,
  workerPrompt,
  repairPrompt,
  workerPlan,
  executeCommand,
  runWorker,
  runVerify,
  verifyInvocation,
};
