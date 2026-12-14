"use strict";
/*
 * factory-view — read-only station board for the autonomous dev pipeline (F-133).
 *
 * The operator's mental model is a factory: every feature moves through ordered
 * stations (intake -> design -> implement -> verify -> land -> deploy). This
 * module turns the orchestrator journal, event log, lander lease and board into
 * that one ordered view. It is PURE by contract: callers pass every input and a
 * clock, so the model is deterministic and unit-testable. It never reads disk,
 * never writes orchestrator state, and never invents missing data.
 */

const lib = require("./orchestrator-lib");

const DAY_MS = 24 * 60 * 60 * 1000;
const WINDOW_MS = 7 * DAY_MS;
const STATIONS = Object.freeze(["intake", "design", "implement", "verify", "land", "deploy"]);
const LABELS = Object.freeze({
  intake: "Intake",
  design: "Design",
  implement: "Implement",
  verify: "Verify",
  land: "Land",
  deploy: "Deploy",
});
const TERMINAL = new Set(["done", "quarantined"]);
const RUNNING = new Set(["admitted", "running", "landing"]);
const PHASE_TO_STATION = Object.freeze({
  intake: "intake",
  prep: "design",
  design: "design",
  implement: "implement",
  verify: "verify",
  land: "land",
  deploy: "deploy",
});

function stationOf(job) {
  if (job.state === "landing") return "land";
  if (job.state === "landed") return "deploy";
  if (job.state === "deployed") return "deploy";
  return PHASE_TO_STATION[job.phase] || null;
}

function isEligibleRow(row) {
  if (!row || !row.id) return false;
  const section = String(row.section || "").toLowerCase();
  if (section === "archive" || section === "frozen") return false;
  const status = String(row.status || "").toLowerCase();
  if (["archived", "done", "shipped", "closed", "frozen"].includes(status)) return false;
  return true;
}

function reasonFor(job, ctx) {
  if (job.state === "retry_wait") {
    return { code: "retry_wait", sentence: `waiting to retry: ${job.reason || "scheduled"}` };
  }
  try {
    const verdict = lib.blockingReason(job, ctx);
    return { code: verdict.code, sentence: verdict.sentence };
  } catch {
    return { code: job.state || "idle", sentence: `${job.state || "idle"} ${job.phase || ""}`.trim() };
  }
}

function card(job, now, ctx) {
  const running = RUNNING.has(job.state);
  const elapsed = running && Number.isFinite(job.enqueuedAt) ? Math.max(0, now - job.enqueuedAt) : null;
  return {
    feature: job.feature,
    phase: job.phase,
    state: job.state,
    worker: job.worker || null,
    running,
    queued: !running,
    elapsedMs: elapsed,
    reason: running ? null : reasonFor(job, ctx),
    outcome: job.outcome || null,
    code: job.code || null,
    question: (job.blocker && job.blocker.question) || job.question || null,
    assumptions: Array.isArray(job.assumptions) ? job.assumptions : Array.isArray(job.brief && job.brief.assumptions) ? job.brief.assumptions : [],
    awaitingLandApproval: Boolean(job.awaiting_land_approval),
    effectiveTier: job.effectiveTier || job.tier || (job.brief && job.brief.tier) || null,
  };
}

function intakeCard(row) {
  return {
    feature: row.id,
    phase: "intake",
    state: "queued",
    worker: null,
    running: false,
    queued: false,
    elapsedMs: null,
    reason: null,
  };
}

function median(values) {
  if (!values.length) return null;
  const sorted = values.slice().sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
}

/* Rolling 7-day flow health. Completed cycles come from the append-only event
 * journal (enqueue -> transition/done); a missing history is "unavailable",
 * never zero. Cost is passed through only when it was actually attributed. */
function buildHealth(events, jobs, now, cost) {
  const list = Array.isArray(events) ? events : [];
  const windowStart = now - WINDOW_MS;
  const enqueued = new Map();
  for (const ev of list) {
    if (ev && ev.type === "enqueue") {
      const key = ev.id || ev.feature;
      if (key && !enqueued.has(key)) enqueued.set(key, Number(ev.ts));
    }
  }
  const cycles = [];
  let retries = 0;
  let failures = 0;
  for (const ev of list) {
    const ts = Number(ev && ev.ts);
    if (!Number.isFinite(ts) || ts < windowStart || ts > now) continue;
    if (ev.type !== "transition") continue;
    if (ev.to === "done") {
      const start = enqueued.get(ev.id || ev.feature);
      if (Number.isFinite(start) && ts >= start) cycles.push(ts - start);
    } else if (ev.to === "retry_wait") {
      retries += 1;
    } else if (ev.to === "failed") {
      failures += 1;
    }
  }
  const healthy = {
    window: "7d",
    windowMs: WINDOW_MS,
    sampleSize: cycles.length,
    throughput: cycles.length,
    medianCycleMs: median(cycles),
    retries,
    failures,
    cost: normalizeCost(cost),
  };
  return healthy;
}

function normalizeCost(cost) {
  if (cost && typeof cost === "object") {
    return { ...cost, status: cost.status || "available" };
  }
  return {
    status: "unavailable",
    coverage: { attributedFeatures: 0, note: "no session -> feature attribution available" },
  };
}

function attentionFor({ jobs, approvals, pause, landLock }) {
  const items = [];
  for (const job of jobs) {
    if (job.phase === "design" && job.state !== "done" && job.state !== "quarantined") {
      if (lib.approvalRequired(job.risk, approvals, job.feature)) {
        items.push({
          kind: "approval_required",
          feature: job.feature,
          reason: `high-risk plan needs explicit approval: orchestrator approve --feature ${job.feature} --kind plan`,
        });
      }
    }
    if (job.state === "failed") {
      if (job.code === "needs_input") {
        items.push({
          kind: "needs_input",
          feature: job.feature,
          question: (job.blocker && job.blocker.question) || job.reason || null,
          reason: `needs input: ${(job.blocker && job.blocker.question) || job.reason || "operator answer required"}`,
        });
      } else {
        items.push({ kind: "failed", feature: job.feature, reason: job.reason || job.code || "job failed" });
      }
    }
    if (job.state === "quarantined") {
      items.push({ kind: "quarantined", feature: job.feature, reason: job.reason || "quarantined for a human" });
    }
    if (job.awaiting_land_approval && job.state !== "landed" && job.state !== "done") {
      items.push({
        kind: "awaiting_land_approval",
        feature: job.feature,
        tier: job.effectiveTier || job.tier || (job.brief && job.brief.tier) || null,
        reason: `landing parked for approval: orchestrator approve --feature ${job.feature} --kind land`,
      });
    }
  }
  if (pause && pause.reason) {
    items.push({
      kind: "paused",
      feature: null,
      reason: `scheduler paused: ${pause.reason}${pause.detail ? ` (${pause.detail})` : ""}`,
    });
  }
  if (landLock && landLockLive(landLock) === false) {
    items.push({
      kind: "lander_stale",
      feature: landLock.feature || null,
      reason: `lander lease for ${landLock.feature || "unknown"} is stale; retry the land step`,
    });
  }
  return items;
}

function landLockLive(rec) {
  if (!rec) return null;
  if (typeof rec.live === "boolean") return rec.live;
  if (rec.status && typeof rec.status.live === "boolean") return rec.status.live;
  return null;
}

function resolveSources(cost, sources) {
  const base = {
    board: "ok",
    journal: "ok",
    events: "ok",
    cost: cost ? "ok" : "unavailable",
  };
  return { ...base, ...(sources || {}) };
}

function buildView(input = {}) {
  const now = Number.isFinite(input.now) ? input.now : Date.now();
  const rows = Array.isArray(input.rows) ? input.rows : [];
  const jobs = Array.isArray(input.jobs) ? input.jobs : [];
  const events = Array.isArray(input.events) ? input.events : [];
  const approvals = input.approvals && typeof input.approvals === "object" ? input.approvals : {};
  const sources = resolveSources(input.cost, input.sources);
  const ctx = { jobs, pause: input.pause || null, approvals, now };

  const lanes = new Map(STATIONS.map((key) => [key, []]));
  const journaled = new Set();
  for (const job of jobs) {
    if (!job || TERMINAL.has(job.state)) continue;
    journaled.add(job.feature);
    const station = stationOf(job);
    if (station && lanes.has(station)) lanes.get(station).push(card(job, now, ctx));
  }
  for (const row of rows) {
    if (!isEligibleRow(row)) continue;
    if (journaled.has(String(row.id).toUpperCase())) continue;
    lanes.get("intake").push(intakeCard(row));
  }

  const stations = STATIONS.map((key) => ({ key, label: LABELS[key], items: lanes.get(key) }));
  const daemonRaw = input.daemon && typeof input.daemon === "object" ? input.daemon : null;
  const daemon = daemonRaw
    ? {
        live: typeof daemonRaw.live === "boolean" ? daemonRaw.live : Boolean(daemonRaw.status && daemonRaw.status.live),
        pid: daemonRaw.pid || null,
        heartbeatAt: daemonRaw.heartbeatAt || null,
        startedAt: daemonRaw.startedAt || null,
      }
    : null;
  return {
    refreshedAt: now,
    stations,
    attention: attentionFor({ jobs, approvals, pause: input.pause, landLock: input.landLock }),
    health: buildHealth(events, jobs, now, input.cost),
    daemon,
    sources,
    empty: rows.length === 0 && jobs.length === 0,
  };
}

/* --------------------------------------------------------------- rendering */

const COLORS = {
  running: "\u001b[32m",
  queued: "\u001b[33m",
  attention: "\u001b[31m",
  dim: "\u001b[2m",
  reset: "\u001b[0m",
};

function paint(text, color, ansi) {
  return ansi ? `${COLORS[color] || ""}${text}${COLORS.reset}` : text;
}

function fmtAge(ms) {
  if (!Number.isFinite(ms)) return "";
  const min = Math.round(ms / 60000);
  if (min < 1) return "<1m";
  if (min < 60) return `${min}m`;
  const hours = Math.round(min / 60);
  return hours < 48 ? `${hours}h` : `${Math.round(hours / 24)}d`;
}

function fmtCost(cost) {
  if (!cost || cost.status === "unavailable") {
    return "unavailable (missing coverage is not zero)";
  }
  const amount = typeof cost.amount === "number" ? cost.amount : null;
  const currency = cost.currency || "USD";
  return amount === null ? "available" : `${amount} ${currency}`;
}

function render(view, opts = {}) {
  const ansi = opts.ansi === true;
  const lines = [];
  const failedSources = Object.entries(view.sources || {})
    .filter(([key, value]) => key !== "cost" && value === "error")
    .map(([key]) => key);
  lines.push(paint(`Factory — refreshed ${new Date(view.refreshedAt).toISOString()}`, "dim", ansi));
  if (failedSources.length) {
    lines.push(
      paint(
        `stale snapshot: unreadable ${failedSources.join(", ")} — retry: node scripts/orchestrator.js view`,
        "attention",
        ansi
      )
    );
  }
  if (view.empty) {
    lines.push("");
    lines.push("No active work — start with the intake workflow:");
    lines.push("  node scripts/backlog.js add --title \"<work item>\" --lane <lane> --priority P2");
  }

  if (!view.empty) {
    for (const station of view.stations) {
      lines.push("");
      lines.push(`[${station.label}]`);
      if (!station.items.length) {
        lines.push(paint("  (none)", "dim", ansi));
        continue;
      }
      for (const item of station.items) {
        const flag = item.running ? "RUNNING" : "QUEUED";
        const color = item.running ? "running" : "queued";
        const worker = item.worker ? ` ${item.worker}` : "";
        const age = item.elapsedMs !== null ? ` ${fmtAge(item.elapsedMs)}` : "";
        const why = item.reason ? ` — ${item.reason.sentence}` : "";
        lines.push(paint(`  ${item.feature} ${flag}${worker}${age}${why}`, color, ansi));
      }
    }
  }

  lines.push("");
  lines.push("[Attention]");
  if (!view.attention.length) {
    lines.push(paint("  (none)", "dim", ansi));
  } else {
    for (const item of view.attention) {
      const who = item.feature ? `${item.feature}: ` : "";
      lines.push(paint(`  ${item.kind} — ${who}${item.reason}`, "attention", ansi));
    }
  }

  lines.push("");
  lines.push(`[Health — ${view.health.window}]`);
  if (view.sources.events === "error") {
    lines.push("  history: unavailable (event journal unreadable)");
  } else {
    const med = view.health.medianCycleMs === null ? "n/a" : fmtAge(view.health.medianCycleMs);
    lines.push(
      `  throughput ${view.health.throughput} · median cycle ${med} · retries ${view.health.retries} · failures ${view.health.failures} · sample ${view.health.sampleSize}`
    );
  }
  lines.push(`  cost: ${fmtCost(view.health.cost)}`);
  return lines.join("\n");
}

module.exports = { STATIONS, buildView, buildHealth, render };
