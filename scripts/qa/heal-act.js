#!/usr/bin/env node
"use strict";
/*
 * heal-act — the bounded action executor for the self-healing loop (F-076).
 *
 * The pure control plane (`heal-lib.js`) decides; this module is the only place
 * that runs a process or writes a worktree. It never derives a command from
 * evidence: a command must come from a project-owned playbook under
 * `.agents/playbooks/`, is parsed to an argv array, rejects shell
 * metacharacters, and is bounded by timeout + kill switch polling.
 *
 * `auto` executes allowlisted T0 playbooks. `assist` prepares an isolated T1
 * worktree + handoff and stops there; T1 is never auto-landed by this module.
 */

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { spawn, spawnSync } = require("child_process");
const healLib = require("./heal-lib.js");
const store = require("./heal-store.js");

const MAX_OUTPUT = 64 * 1024;
const AUDIT_TAIL = 2000;

/* ------------------------------------------------ runtime-pluggable T1 (F-092)
 *
 * `repairDecision(...).kind === "prepare"` stops at an isolated worktree +
 * handoff by default. When the operator explicitly names a runtime
 * (`--agent opencode|agy|auto`), `dispatchT1` runs one bounded headless repair
 * there. `auto` is the only failover consent, and only for a quota/funds stop:
 * every other technical failure ends the attempt so a provider is never
 * switched silently.
 */
const REPAIR_RUNTIMES = Object.freeze(["opencode", "agy"]);
const AUTO_RUNTIME_ORDER = Object.freeze(["opencode", "agy"]);
const QUOTA_FAILURE_RE =
  /\b(?:insufficient (?:balance|funds|credits?|quota)|funds? (?:error|exhausted)|quota (?:exceeded|exhausted)|credits? (?:exhausted|expired|insufficient)|usage limit|billing (?:error|issue)|payment required|top[- ]?up|http 402)\b/i;
const TECHNICAL_FAILURE_RE =
  /\b(?:econnrefused|enotfound|etimedout|eai_again|network|rate limit|429|401|403|unauthorized|forbidden|auth(?:entication)? (?:error|failed)|api key|enomem|enospc|out of memory|no space left)\b/i;
const REPAIR_RESULT_SCHEMA = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  type: "object",
  additionalProperties: false,
  required: ["result", "files_changed", "evidence", "deferred_risks"],
  properties: {
    result: { type: "string", enum: ["repaired", "blocked"] },
    files_changed: { type: "array", items: { type: "string" } },
    evidence: { type: "string" },
    deferred_risks: { type: "array", items: { type: "string" } },
  },
};

function sha256(text) {
  return crypto.createHash("sha256").update(String(text)).digest("hex");
}

function playbookDir(root, policy) {
  const rel = policy?.repair?.playbook_dir || path.join(".agents", "playbooks");
  return path.resolve(root, rel);
}

/* Load every `<action>.md` playbook. A malformed or duplicate playbook is an
 * error the caller can refuse on; it is never silently replaced. */
function loadPlaybooks(root, policy) {
  const dir = playbookDir(root, policy);
  const result = { dir, byAction: {}, playbooks: [], errors: [] };
  let files = [];
  try {
    files = fs.readdirSync(dir).filter((f) => f.endsWith(".md") && !/^readme/i.test(f)).sort();
  } catch (_) {
    return result;
  }
  for (const file of files) {
    const full = path.join(dir, file);
    try {
      const playbook = healLib.parsePlaybook(fs.readFileSync(full, "utf8"), { name: file.replace(/\.md$/, "") });
      if (result.byAction[playbook.action]) {
        result.errors.push({ file, error: `duplicate action ${playbook.action} (already ${result.byAction[playbook.action].name})` });
        continue;
      }
      result.byAction[playbook.action] = playbook;
      result.playbooks.push({ ...playbook, file });
    } catch (e) {
      result.errors.push({ file, error: e.message });
    }
  }
  return result;
}

function tail(text) {
  return String(text || "").slice(-MAX_OUTPUT);
}

/* Run an argv array. No shell. Stops on timeout or when `shouldAbort()` says the
 * kill switch flipped (polled every `pollMs`, default 2s; a SIGTERM is followed
 * by SIGKILL after 2s). */
function executeCommand(argv, opts = {}) {
  return new Promise((resolve) => {
    const started = Date.now();
    const timeoutMs = Math.max(1000, Number(opts.timeoutMs) || 600000);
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
        env: { ...process.env, ...(opts.env || {}), AGENT_HARNESS_HEAL_ATTEMPT: "1" },
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (e) {
      resolve({ ok: false, exit_code: null, signal: null, timed_out: false, aborted: false, error: e.message, stdout: "", stderr: "", duration_ms: 0 });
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
    child.on("error", (e) => finish(null, null, e));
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

/* Resolve the operator's runtime choice. `auto` is the only value that permits
 * a failover hop, and the order is deterministic (opencode first: zero change
 * for the default path). Policy may pin a single runtime; a typo refuses. */
function resolveRepairRuntime(requested, policy = {}) {
  const raw = String(requested || policy?.repair?.agent || "opencode").trim().toLowerCase();
  if (raw === "auto") return { requested: "auto", order: [...AUTO_RUNTIME_ORDER], failover: true };
  if (!REPAIR_RUNTIMES.includes(raw)) {
    throw new Error(`heal: invalid agent "${raw}" (expected ${REPAIR_RUNTIMES.join(", ")}, or auto).`);
  }
  return { requested: raw, order: [raw], failover: false };
}

/* A headless invocation is an argv array (never a shell string). `agy` uses the
 * strict JSON schema contract; `opencode` keeps the established `run` shape. */
function buildRepairInvocation(runtime, opts = {}) {
  if (!REPAIR_RUNTIMES.includes(runtime)) throw new Error(`heal: unknown repair runtime "${runtime}"`);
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
  const args = ["run", ...(model ? ["-m", model] : []), prompt];
  return { runtime, bin, args, label: `${bin} run${model ? ` -m ${model}` : ""} <prompt>` };
}

function repairPrompt(item, handoffPath) {
  const id = item && item.id ? item.id : "heal-item";
  return [
    `You are the bounded T1 repair agent for self-healing item ${id}.`,
    `Read the reproduce-first handoff at ${handoffPath} first.`,
    "Work only inside this isolated heal worktree. Reproduce the failing check, make the smallest fix, and leave the branch ready for human review.",
    "Do not edit .agents/heal.json, gate/evaluator scripts, CI workflows, or secrets. Do not merge, push, or land.",
    'Finish with JSON: {result: "repaired"|"blocked", files_changed: string[], evidence: string, deferred_risks: string[]}.',
  ].join("\n");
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

/* Walk the declared state machine into `attempting` (classified -> planned ->
 * attempting; detected/reopened/escalated enter through their legal edge). */
function enterAttempting(state) {
  let cur = state || "classified";
  const step = (to) => {
    const chain = healLib.advance(cur, to);
    cur = chain[chain.length - 1];
  };
  if (cur === "detected") step("classified");
  if (["classified", "escalated", "reopened"].includes(cur)) step("planned");
  if (cur === "planned") step("attempting");
  if (cur !== "attempting") throw new Error(`heal: cannot dispatch from state ${state}`);
  return cur;
}

function finishAttempt(item, attempt, state, outcome, reason) {
  const next = {
    ...item,
    state,
    outcome,
    reason: reason || null,
    attempts: [...(item.attempts || []), attempt],
    last_seen: attempt.finished_at || item.last_seen,
  };
  if (state === "closed") next.closed_at = attempt.finished_at;
  return next;
}

/* One attempt. The item is persisted as `attempting` before the command starts,
 * so a crash mid-attempt leaves evidence; the final snapshot and audit entry are
 * written whatever happens. */
async function attempt(root, item, playbook, policy, opts = {}) {
  const now = opts.now || Date.now();
  const startedAt = new Date(now).toISOString();
  const attempt = {
    id: `att-${item.sig8 || sha256(item.signature || item.id).slice(0, 8)}-${now}`,
    action: playbook.action,
    playbook: playbook.name,
    playbook_sha256: playbook.sha256,
    argv: playbook.command,
    started_at: startedAt,
    finished_at: null,
    ok: null,
    exit_code: null,
    signal: null,
    timed_out: false,
    aborted: false,
    duration_ms: null,
    reason: null,
  };

  if (typeof opts.shouldAbort === "function" && opts.shouldAbort()) {
    return { refused: "kill switch is engaged", item, attempt: null };
  }

  store.appendAudit(root, {
    kind: "attempt_start",
    item: item.id,
    signature: item.signature,
    tier: item.tier,
    action: playbook.action,
    playbook: playbook.name,
    playbook_sha256: playbook.sha256,
    prompt_sha256: sha256(item.repro || ""),
    argv: playbook.command,
    actor: "heal",
  }, opts);

  let running;
  try {
    running = healLib.advance(item.state || "classified", "attempting");
  } catch (e) {
    return { refused: e.message, item, attempt: null };
  }
  const attempting = { ...item, state: running[running.length - 1], attempts: [...(item.attempts || []), { ...attempt, running: true }] };
  store.updateItem(root, attempting, opts);

  const result = await executeCommand(playbook.command, {
    root,
    timeoutMs: Math.min(playbook.timeout_sec, policy?.repair?.max_runtime_sec || 900) * 1000,
    pollMs: (policy?.repair?.kill_poll_sec || 2) * 1000,
    shouldAbort: opts.shouldAbort,
  });

  attempt.finished_at = new Date(now + result.duration_ms).toISOString();
  attempt.exit_code = result.exit_code;
  attempt.signal = result.signal;
  attempt.timed_out = result.timed_out;
  attempt.aborted = result.aborted;
  attempt.duration_ms = result.duration_ms;
  attempt.ok = result.ok;
  attempt.reason = result.aborted ? "kill switch engaged mid-attempt" : result.timed_out ? "timeout" : result.ok ? "exit 0" : result.error || `exit ${result.exit_code}`;

  const outcome = result.ok ? "resolved" : result.aborted ? "aborted" : "failed";
  const moving = healLib.advance(attempting.state, result.ok ? "closed" : "escalated");
  const next = finishAttempt(attempting, attempt, moving[moving.length - 1], outcome, attempt.reason);

  /* Rebuild the losing attempt marker: the running copy must not remain. */
  next.attempts = (next.attempts || []).filter((a) => !a.running);
  store.updateItem(root, next, opts);

  const breaker = healLib.breakerNext(opts.state || store.readState(root, opts), policy, now + result.duration_ms, result.ok);
  store.recordBreaker(root, breaker, { ...opts, now: now + result.duration_ms });

  store.appendAudit(root, {
    kind: "attempt_end",
    item: item.id,
    signature: item.signature,
    action: playbook.action,
    state: next.state,
    outcome,
    ok: result.ok,
    exit_code: result.exit_code,
    signal: result.signal,
    timed_out: result.timed_out,
    aborted: result.aborted,
    duration_ms: result.duration_ms,
    output_sha256: sha256(result.stdout + result.stderr),
    output_tail: store.redactString(result.stdout + "\n" + result.stderr, AUDIT_TAIL),
    breaker,
    actor: "heal",
  }, opts);

  return { item: next, attempt, breaker, result };
}

function git(root, args) {
  return spawnSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 60000 });
}

/* Prepare a T1 item: an isolated git worktree plus a bounded handoff. No product
 * file in the main checkout is touched, and no agent is dispatched here. */
function prepareT1(root, item, policy, opts = {}) {
  const now = opts.now || Date.now();
  const main = store.mainCheckout(root);
  const id = String(item.id || `heal-${item.sig8 || "signal"}`).replace(/[^A-Za-z0-9._-]/g, "-");
  const branch = `heal/${id}`;
  const base = path.join(main, ".agents", "qa-runs", "heal");
  const worktree = path.join(base, "worktrees", id);
  const handoff = path.join(base, "handoffs", `${id}.md`);
  fs.mkdirSync(path.dirname(worktree), { recursive: true });
  fs.mkdirSync(path.dirname(handoff), { recursive: true });

  let created = false;
  let worktreeError = null;
  if (!fs.existsSync(path.join(worktree, ".git"))) {
    let add = git(main, ["worktree", "add", "-b", branch, worktree, "HEAD"]);
    if (add.status !== 0 && /already exists/i.test(String(add.stderr || ""))) {
      add = git(main, ["worktree", "add", worktree, branch]);
    }
    if (add.status !== 0) worktreeError = String(add.stderr || add.stdout || `exit ${add.status}`).trim().slice(0, 500);
    else created = true;
  }

  const markdown = healLib.handoffMarkdown(item, { policy, worktree, branch });
  fs.mkdirSync(path.dirname(handoff), { recursive: true });
  const tmp = `${handoff}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, markdown + "\n", "utf8");
  fs.renameSync(tmp, handoff);

  const attempt = {
    id: `prep-${item.sig8 || "signal"}-${now}`,
    action: "patch",
    playbook: "assist",
    started_at: new Date(now).toISOString(),
    finished_at: new Date(now).toISOString(),
    ok: !worktreeError,
    prepared: !worktreeError,
    reason: worktreeError || "isolated worktree + handoff prepared",
  };
  /* `deferState` keeps the item where it is so `dispatchT1` can walk it into
   * `attempting` itself; the default still ends at the human-approval stop. */
  let state = item.state || "classified";
  if (opts.deferState !== true) {
    let moving;
    try {
      moving = healLib.advance(state, "escalated");
    } catch (e) {
      return { refused: e.message, item, attempt: null };
    }
    state = moving[moving.length - 1];
  }
  const next = {
    ...item,
    state,
    outcome: opts.deferState === true ? item.outcome : worktreeError ? "failed" : "handoff",
    reason: opts.deferState === true
      ? item.reason || "isolated worktree + handoff prepared"
      : worktreeError ? `worktree failed: ${worktreeError}` : "T1 prepared for a human/agent (no auto-land)",
    worktree,
    handoff_path: handoff,
    attempts: [...(item.attempts || []), attempt],
    last_seen: attempt.finished_at,
  };
  store.updateItem(root, next, opts);
  store.appendAudit(root, {
    kind: "assist_prepare",
    item: item.id,
    signature: item.signature,
    tier: item.tier,
    branch,
    worktree,
    handoff,
    created,
    error: worktreeError,
    prompt_sha256: sha256(item.repro || ""),
    actor: "heal",
  }, opts);
  return { item: next, attempt, worktree, handoff, created, error: worktreeError };
}

/* One bounded T1 dispatch. The operator's explicit runtime choice is the only
 * consent to run a model; `auto` is the only consent to one quota failover.
 * A model claim is never trusted: after exit 0 the item's own playbook command
 * is re-run in the isolated worktree, and only a green re-run reaches
 * `verified`. The item still stops there — T1 never auto-lands. */
async function dispatchT1(root, item, playbook, policy, opts = {}) {
  const now = opts.now || Date.now();
  const choice = resolveRepairRuntime(opts.agent, policy);
  const verifyCmd = Array.isArray(playbook?.command) && playbook.command.length ? playbook.command : null;
  if (!verifyCmd) return { refused: `no verification playbook for ${item.action || item.playbook || "patch"}`, item };

  const prep = prepareT1(root, item, policy, { ...opts, now, deferState: true });
  if (prep.refused) return prep;
  if (prep.error) return { refused: `worktree failed: ${prep.error}`, item: prep.item };

  const prompt = repairPrompt(item, prep.handoff);
  const timeoutMs = Math.min(playbook.timeout_sec || 900, policy?.repair?.max_runtime_sec || 900) * 1000;
  const pollMs = (policy?.repair?.kill_poll_sec || 2) * 1000;
  let current = prep.item;
  let previousRuntime = null;
  let failoverUsed = false;
  let final = null;

  for (const runtime of choice.order) {
    if (opts.shouldAbort && opts.shouldAbort()) {
      return { refused: "kill switch is engaged", item: current };
    }
    const invocation = buildRepairInvocation(runtime, {
      prompt,
      model: opts.model || policy?.repair?.model,
      schemaPath: runtime === "agy" ? opts.schemaPath : undefined,
      bin: opts.bins?.[runtime],
    });
    const startedAt = new Date(now).toISOString();
    const attempt = {
      id: `dispatch-${item.sig8 || sha256(item.signature || item.id).slice(0, 8)}-${runtime}-${now}`,
      action: "dispatch",
      playbook: playbook.name,
      playbook_sha256: playbook.sha256,
      runtime,
      argv_label: invocation.label,
      failover_from: previousRuntime,
      started_at: startedAt,
      finished_at: null,
      ok: null,
      exit_code: null,
      signal: null,
      timed_out: false,
      aborted: false,
      duration_ms: null,
      reason: null,
      agent_result: null,
      verification: null,
    };

    store.appendAudit(root, {
      kind: "dispatch_start",
      item: item.id,
      signature: item.signature,
      tier: item.tier,
      runtime,
      argv: invocation.args.map((a) => (a === prompt ? "<prompt>" : a)),
      argv_label: invocation.label,
      worktree: prep.worktree,
      handoff: prep.handoff,
      prompt_sha256: sha256(prompt),
      failover_from: previousRuntime,
      actor: "heal",
    }, opts);

    const attempting = enterAttempting(current.state);
    store.updateItem(root, {
      ...current,
      state: attempting,
      attempts: [...(current.attempts || []), { ...attempt, running: true }],
    }, opts);

    const result = await executeCommand([invocation.bin, ...invocation.args], {
      root: prep.worktree,
      timeoutMs,
      pollMs,
      shouldAbort: opts.shouldAbort,
    });
    const classified = classifyRepairResult(result);
    attempt.finished_at = new Date(now + result.duration_ms).toISOString();
    attempt.exit_code = result.exit_code;
    attempt.signal = result.signal;
    attempt.timed_out = result.timed_out;
    attempt.aborted = result.aborted;
    attempt.duration_ms = result.duration_ms;
    attempt.ok = classified.ok;
    attempt.reason = classified.reason;
    attempt.agent_result = parseRepairAgentResult(runtime, result.stdout);

    /* A quota/funds stop is the only failover, and only when `auto` asked for it.
     * Everything else ends the attempt so a provider is never swapped silently. */
    const hop = !classified.ok && classified.quota && choice.failover && runtime !== choice.order[choice.order.length - 1];
    if (hop) {
      failoverUsed = true;
      previousRuntime = runtime;
      current = {
        ...current,
        state: attempting,
        attempts: [...(current.attempts || []).filter((a) => !a.running), attempt],
        runtime,
        failover: { from: runtime, reason: "quota" },
      };
      store.updateItem(root, current, opts);
      store.appendAudit(root, {
        kind: "dispatch_failover",
        item: item.id,
        from: runtime,
        to: choice.order[choice.order.length - 1],
        reason: "quota/funds stop",
        actor: "heal",
      }, opts);
      continue;
    }

    let verification = null;
    let verified = false;
    let outcome = "failed";
    let reason = classified.reason;
    if (classified.ok) {
      const run = await executeCommand(verifyCmd, {
        root: prep.worktree,
        timeoutMs,
        pollMs,
        shouldAbort: opts.shouldAbort,
      });
      verification = {
        argv: verifyCmd,
        ok: run.ok,
        exit_code: run.exit_code,
        timed_out: run.timed_out,
        aborted: run.aborted,
        duration_ms: run.duration_ms,
      };
      verified = run.ok;
      outcome = verified ? "verified" : "failed";
      reason = verified ? "agent repaired; verification green in the isolated worktree" : `agent exit 0 but verification failed (exit ${run.exit_code == null ? "?" : run.exit_code})`;
    }
    attempt.verification = verification;

    const dest = verified ? "verified" : "escalated";
    const moving = healLib.advance(attempting, dest);
    final = {
      ...current,
      state: moving[moving.length - 1],
      outcome,
      reason,
      runtime,
      failover: previousRuntime ? { from: previousRuntime, reason: "quota" } : null,
      worktree: prep.worktree,
      handoff_path: prep.handoff,
      verification,
      attempts: [...(current.attempts || []).filter((a) => !a.running), attempt],
      last_seen: attempt.finished_at,
    };
    store.updateItem(root, final, opts);
    store.appendAudit(root, {
      kind: "dispatch_end",
      item: item.id,
      signature: item.signature,
      tier: item.tier,
      runtime,
      state: final.state,
      outcome,
      ok: classified.ok,
      exit_code: result.exit_code,
      timed_out: result.timed_out,
      aborted: result.aborted,
      duration_ms: result.duration_ms,
      output_sha256: sha256(result.stdout + result.stderr),
      output_tail: store.redactString(result.stdout + "\n" + result.stderr, AUDIT_TAIL),
      verification,
      failover_used: failoverUsed,
      actor: "heal",
    }, opts);
    break;
  }

  if (!final) return { refused: `no repair runtime produced a result (${choice.order.join(", ")})`, item: current };
  return {
    item: final,
    attempt: final.attempts[final.attempts.length - 1],
    worktree: prep.worktree,
    handoff: prep.handoff,
    runtime: final.runtime,
    verified: final.state === "verified",
    failover: final.failover,
    verification: final.verification,
  };
}

function quarantine(root, item, reason, opts = {}) {
  const now = opts.now || Date.now();
  let moving;
  try {
    moving = healLib.advance(item.state || "classified", "quarantined");
  } catch (e) {
    return { refused: e.message, item };
  }
  const next = {
    ...item,
    state: moving[moving.length - 1],
    outcome: "quarantined",
    reason: reason || "deterministic quarantine",
    quarantined_at: new Date(now).toISOString(),
  };
  store.updateItem(root, next, opts);
  store.appendAudit(root, { kind: "quarantine", item: item.id, signature: item.signature, reason: next.reason, actor: "heal" }, opts);
  return { item: next };
}

module.exports = {
  MAX_OUTPUT,
  REPAIR_RUNTIMES,
  AUTO_RUNTIME_ORDER,
  REPAIR_RESULT_SCHEMA,
  playbookDir,
  loadPlaybooks,
  executeCommand,
  attempt,
  prepareT1,
  dispatchT1,
  quarantine,
  resolveRepairRuntime,
  buildRepairInvocation,
  repairPrompt,
  classifyRepairResult,
  parseRepairAgentResult,
  enterAttempting,
  sha256,
};
