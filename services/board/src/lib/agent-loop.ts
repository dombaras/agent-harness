/**
 * Agent-loop reader (server-only contract owner).
 *
 * Aggregates the superadmin "Agent loop" tab from developer-machine artifacts
 * that the harness already writes:
 *
 *   .serve/*.pid                         live serve records (serve.js)
 *   .serve/orchestrator/state.json       feature orchestrator journal (F-068)
 *   .serve/orchestrator/events.jsonl     orchestrator transition log
 *   .agents/qa-runs/nightly/latest.json  nightly QA batch report
 *   .agents/qa-runs/heal/state.json      heal derived state (F-076)
 *   .agents/qa-runs/heal/latest.json     heal report pointer
 *   .agents/feedback.json                feedback-loop policy + kill switch
 *   .agents/auto-checkpoint.json         auto-resume runner heartbeat
 *
 * Every read is defensive: a missing or malformed artifact degrades its lane to
 * `unknown` with an explicit source status; it never throws and never invents a
 * healthy verdict. When this is not a local development server (or the checkout
 * has no `.agents/`), the reader returns an explicit deployed response with no
 * local controls.
 *
 * The client panel imports the response *type only*, so `node:fs` here is safe
 * to reference from a `"use client"` component.
 */

import fs from "node:fs";
import path from "node:path";
import {
  buildFactoryView,
  rowReferencesHeal,
  type FactoryBoardRow,
  type FactoryOrigin,
  type FactoryView,
} from "./agent-loop-factory";
import { isProcessAlive } from "./agent-loop-process";
import {
  isRunnerRecordLive,
  readRunnerLock,
  runnerLogPath,
  type RunnerLockRecord,
} from "./orchestrator-runner-lock";

export { FACTORY_STATIONS, buildFactoryView, factoryOriginOf, rowReferencesHeal } from "./agent-loop-factory";
export type {
  FactoryAttention,
  FactoryAttentionKind,
  FactoryBoardRow,
  FactoryCost,
  FactoryHealth,
  FactoryItem,
  FactoryOrigin,
  FactoryStation,
  FactoryStationKey,
  FactoryView,
  FactoryViewInput,
} from "./agent-loop-factory";

export const AGENT_LANES = ["run-loop", "heal", "feedback", "nightly", "orchestrator"] as const;
export type AgentLaneKey = (typeof AGENT_LANES)[number];

export type LaneStatus = "running" | "paused" | "idle" | "unknown";
export type LaneResult = "pass" | "fail" | "unknown";
export type OverallVerdict = "healthy" | "attention" | "unknown";

export interface AgentLane {
  lane: AgentLaneKey;
  status: LaneStatus;
  lastResult: LaneResult;
  lastAt: string | null;
  detail: string | null;
  /** True when the lane's newest observation is older than its freshness window. */
  stale: boolean;
}

export interface TimelineEntry {
  at: string;
  lane: AgentLaneKey;
  kind: "transition" | "failure" | "landing" | "info";
  summary: string;
  result: LaneResult;
}

export interface QueueItem {
  id: string;
  feature: string;
  phase: string;
  state: string;
  priority: string;
  order: number;
  next: boolean;
  blocker: string | null;
}

export interface AgentMetric {
  key: string;
  value: number | null;
  unit: string;
  source: string;
  observedAt: string | null;
  partial: boolean;
}

export interface ControlState {
  key:
    | "orchestrator-pause"
    | "orchestrator-resume"
    | "orchestrator-take"
    | "orchestrator-approve"
    | "orchestrator-requeue"
    | "orchestrator-preview"
    | "orchestrator-run"
    | "feedback-kill"
    | "feedback-unkill";
  available: boolean;
  reason: string | null;
  requiresConfirm: boolean;
}

/** Whether the autonomous orchestrator is actually enabled and being advanced. */
export interface AgentRunner {
  status: "advancing" | "idle" | "stopped" | "unknown";
  detail: string | null;
}

/** Configured spend guard for unattended runs (null until a budget exists). */
export interface AgentBudget {
  configured: boolean;
  perRunUsd: number | null;
  monthlyUsd: number | null;
  note: string;
}

export interface OrchestratorSummary {
  status: LaneStatus;
  paused: boolean;
  reason: string | null;
  detail: string | null;
  since: string | null;
  activeCount: number;
  queuedCount: number;
  nextFeature: string | null;
}

export interface SourceStatus {
  path: string;
  available: boolean;
  error: string | null;
}

export interface AgentLoopLimitation {
  code: "local-telemetry-unavailable";
  message: string;
}

/** Heal pipeline stage a fix item sits in. Closed items are shown (recently)
 *  but are not actionable; blocked items need a human. */
export type HealStage = "classified" | "attempting" | "blocked" | "closed";

/** One heal-loop product: a detected failure (gate/doctor/nightly/ci/uat/human)
 *  classified for repair. `boardFeature` is the board row heal promoted it to —
 *  that row is the handoff into the dev loop. */
export interface HealItemView {
  id: string;
  source: string | null;
  kind: string | null;
  title: string;
  state: string | null;
  stage: HealStage;
  severity: string | null;
  /** Classification: `product` fixes become board rows for the dev loop. */
  class: string | null;
  risk: string | null;
  playbook: string | null;
  test: string | null;
  errorLine: string | null;
  occurrences: number | null;
  firstSeen: string | null;
  lastSeen: string | null;
  attempts: number;
  /** Outcome of the most recent repair attempt, when recorded. */
  lastAttempt: string | null;
  /** Board row this fix item was promoted to, if any. */
  boardFeature: string | null;
  /** Classified product fix whose board row is waiting at dev Intake (not yet
   *  journaled): an operator can take it into the dev loop right now. */
  readyForDev: boolean;
  /** Classified product fix with no board row yet (promotion pending). */
  awaitingBoardRow: boolean;
}

/** Heal-loop view-model: guards + fix items + the dev-loop handoff queue. */
export interface HealView {
  available: boolean;
  lastRunAt: string | null;
  openCount: number;
  blockedCount: number;
  classifiedCount: number;
  closedCount: number;
  /** Fix items ready to enter the dev loop (subset of items). */
  readyCount: number;
  killSwitch: boolean;
  breakerUntil: string | null;
  redMain: boolean;
  errorBudgetFrozen: boolean;
  consecutiveFailures: number;
  items: HealItemView[];
}

export interface AgentLoopResponse {
  environment: "development" | "deployed";
  localArtifactsAvailable: boolean;
  limitation: AgentLoopLimitation | null;
  generatedAt: string;
  /** True when the autonomous orchestrator is enabled for this checkout. */
  enabled: boolean;
  /** Whether an autonomous runner is actually advancing the queue. */
  runner: AgentRunner;
  /** Plain-language reason for the next pick (priority / blocker / readiness). */
  nextReason: string | null;
  /** Configured spend guard; never an invented cost. */
  budget: AgentBudget;
  verdict: {
    overall: OverallVerdict;
    reason: string;
    currentActivity: string;
    lastUpdated: string;
  };
  lanes: AgentLane[];
  /** Heal loop: fix items, safety guards, and the handoff queue into dev. */
  heal: HealView;
  factory: FactoryView;
  orchestrator: OrchestratorSummary;
  timeline: TimelineEntry[];
  queue: QueueItem[];
  metrics: AgentMetric[];
  controls: ControlState[];
  sources: SourceStatus[];
}

/* ------------------------------------------------------------------ */
/* Internal artifact shapes (loose on purpose — artifacts may drift).  */
/* ------------------------------------------------------------------ */

interface ServeRecord {
  pid?: number | string;
  name?: string;
  group?: string;
  cmd?: string;
  heavy?: boolean;
  startedAt?: string;
}

interface OrchestratorJob {
  id?: string;
  feature?: string;
  phase?: string;
  state?: string;
  priority?: string;
  worker?: string | null;
  risk?: string | null;
  enqueuedAt?: number;
  readyAt?: number;
  updatedAt?: number;
  reason?: string | null;
}

interface OrchestratorState {
  paused?: { reason?: string; detail?: string | null; at?: number } | null;
  approvals?: Record<string, unknown>;
  jobs?: Record<string, OrchestratorJob>;
}

/** `.agents/orchestrator.json` — the operator-owned autonomy switch + budget. */
interface OrchestratorConfig {
  enabled?: boolean;
  budget?: { perRunUsd?: number; monthlyUsd?: number };
}

interface LandLockRecord {
  holder?: string;
  feature?: string | null;
  pid?: number;
  bootId?: string | null;
  procStart?: string | null;
  startedAt?: number;
  heartbeatAt?: number;
  ttlMs?: number;
  live?: boolean;
  status?: { live?: boolean };
}

interface NightlyPhase {
  name?: string;
  status?: string;
  ms?: number;
}

interface NightlyFailure {
  flow?: string;
  phase?: string;
  signature?: string;
  reason?: string;
}

interface NightlyReport {
  verdict?: string;
  startedAt?: string;
  finishedAt?: string;
  durationMs?: number;
  phases?: NightlyPhase[];
  failures?: NightlyFailure[];
}

interface HealAttemptRecord {
  state?: string;
  outcome?: string;
  result?: string;
  ok?: boolean;
  reason?: string;
  verification?: { ok?: boolean };
}

interface HealItem {
  id?: string;
  sig8?: string;
  source?: string;
  kind?: string;
  title?: string;
  test?: string;
  error_line?: string;
  state?: string;
  severity?: string;
  class?: string;
  risk?: string;
  playbook?: string;
  board_row?: string | null;
  occurrences?: number;
  first_seen?: string;
  signature?: string;
  last_seen?: string;
  attempts?: HealAttemptRecord[] | number;
}

interface HealState {
  items?: HealItem[];
  samples?: Array<{ at?: string; source?: string; name?: string; value?: number; unit?: string; ok?: boolean | null }>;
  red_main?: boolean;
  error_budget_frozen?: boolean;
  consecutive_failures?: number;
  breaker_until?: string | null;
}

interface HealLatest {
  stamp?: string;
  generated_at?: string;
  hhi?: number | null;
}

interface FeedbackPolicy {
  kill_switch?: boolean;
  mode?: string;
}

interface AutoCheckpoint {
  session?: string;
  feature?: string;
  activity?: string;
  stop_reason?: string | null;
  at?: string;
}

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

function devRoot(root: string, ...segments: string[]): string {
  return path.join(root, ...segments);
}

function relRoot(...segments: string[]): string {
  return path.join(...segments);
}

function readJsonFile(filePath: string): unknown {
  try {
    if (!fs.existsSync(filePath)) return null;
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch {
    return null;
  }
}

function readEventLog(filePath: string): { events: Array<Record<string, unknown>>; available: boolean } {
  let raw: string;
  try {
    raw = fs.readFileSync(filePath, "utf8");
  } catch {
    return { events: [], available: false };
  }
  const events: Array<Record<string, unknown>> = [];
  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      events.push(JSON.parse(line));
    } catch {
      /* skip a partial line */
    }
  }
  return { events, available: true };
}

function readLiveServes(root: string): ServeRecord[] {
  const dir = devRoot(root, ".serve");
  let entries: string[];
  try {
    entries = fs.readdirSync(dir);
  } catch {
    return [];
  }
  const live: ServeRecord[] = [];
  for (const entry of entries) {
    if (!entry.endsWith(".pid")) continue;
    const raw = readJsonFile(path.join(dir, entry));
    if (!raw || typeof raw !== "object") continue;
    const record = raw as ServeRecord;
    if (!isProcessAlive(Number(record.pid))) continue;
    live.push(record);
  }
  return live;
}

function serveMatches(serves: ServeRecord[], re: RegExp): ServeRecord | null {
  const match = serves.find((record) => re.test(`${record.name ?? ""} ${record.cmd ?? ""} ${record.group ?? ""}`.toLowerCase()));
  return match ?? null;
}

function newestIso(values: Array<string | null | undefined>): string | null {
  const valid = values.filter((value): value is string => typeof value === "string" && !Number.isNaN(Date.parse(value)));
  if (valid.length === 0) return null;
  return valid.sort((a, b) => Date.parse(b) - Date.parse(a))[0];
}

function isStale(at: string | null, windowMs: number, now: number): boolean {
  if (!at) return true;
  return now - Date.parse(at) > windowMs;
}

function toIso(value: unknown): string | null {
  if (typeof value === "number" && Number.isFinite(value)) return new Date(value).toISOString();
  if (typeof value === "string" && !Number.isNaN(Date.parse(value))) return new Date(value).toISOString();
  return null;
}

function sourceOf(filePath: string): string {
  return relRoot(filePath);
}

/* ------------------------------------------------------------------ */
/* Lane readers                                                        */
/* ------------------------------------------------------------------ */

const FRESHNESS_MS = {
  "run-loop": 15 * 60 * 1000,
  heal: 24 * 60 * 60 * 1000,
  feedback: 24 * 60 * 60 * 1000,
  nightly: 26 * 60 * 60 * 1000,
  orchestrator: 15 * 60 * 1000,
} as const;

function readRunLoop(
  serves: ServeRecord[],
  checkpoint: AutoCheckpoint | null,
  runner: RunnerLockRecord | null,
  runnerLive: boolean,
  now: number,
): AgentLane {
  const live = serveMatches(serves, /run-loop|auto-resume|finalize|runner/);
  const runnerAt = runner ? toIso(runner.startedAt) : null;
  const lastAt = newestIso([checkpoint?.at ?? null, live?.startedAt ?? null, runnerAt]);
  const running = Boolean(live) || runnerLive;
  const status: LaneStatus = running ? "running" : runner || checkpoint ? "idle" : "unknown";
  const detail = running
    ? runnerLive
      ? `One-shot runner active${runner?.pid ? ` (pid ${runner.pid})` : ""} · log ${runnerLogPath("")}`
      : `Runner process active${live?.name ? ` (${live.name})` : ""}`
    : runner
      ? `Last one-shot runner exited · log ${runnerLogPath("")}`
      : checkpoint?.feature
        ? `Last activity ${checkpoint.activity ?? "unknown"} on ${checkpoint.feature}`
        : "No auto-resume runner activity recorded";
  return {
    lane: "run-loop",
    status,
    lastResult: status === "unknown" ? "unknown" : "pass",
    lastAt,
    detail,
    stale: status !== "running" && isStale(lastAt, FRESHNESS_MS["run-loop"] * 8, now),
  };
}

function readHeal(serves: ServeRecord[], state: HealState | null, latest: HealLatest | null, policy: FeedbackPolicy | null, now: number): AgentLane {
  const live = serveMatches(serves, /heal/);
  const breakerOpen = Boolean(state?.breaker_until && Date.parse(state.breaker_until) > now);
  const paused = Boolean(policy?.kill_switch) || breakerOpen;
  const failing = (state?.items ?? []).filter((item) => ["escalated", "reverted"].includes(item.state ?? ""));
  const lastAt = newestIso([latest?.generated_at ?? null, ...failing.map((item) => item.last_seen ?? null), live?.startedAt ?? null]);
  const status: LaneStatus = live ? "running" : paused ? "paused" : state || latest ? "idle" : "unknown";
  const lastResult: LaneResult = failing.length > 0 ? "fail" : state || latest ? "pass" : "unknown";
  return {
    lane: "heal",
    status,
    lastResult,
    lastAt,
    detail: paused
      ? policy?.kill_switch
        ? "Heal kill switch is on"
        : `Breaker open until ${state?.breaker_until}`
      : failing.length > 0
        ? `${failing.length} repair item(s) escalated`
        : state
          ? `${state.items?.length ?? 0} tracked item(s), ${state.consecutive_failures ?? 0} consecutive failure(s)`
          : "No heal state recorded",
    stale: isStale(lastAt, FRESHNESS_MS.heal, now),
  };
}

function readFeedback(state: HealState | null, policy: FeedbackPolicy | null, now: number): AgentLane {
  const items = (state?.items ?? []).filter((item) => ["ci", "nightly", "uat", "gate", "human"].includes(item.source ?? ""));
  const open = items.filter((item) => !["resolved", "ignored", "closed"].includes(item.state ?? ""));
  const lastAt = newestIso(items.map((item) => item.last_seen ?? null));
  const paused = Boolean(policy?.kill_switch);
  const status: LaneStatus = paused ? "paused" : open.length > 0 ? "running" : items.length > 0 ? "idle" : "unknown";
  const lastResult: LaneResult = open.some((item) => ["escalated", "quarantined"].includes(item.state ?? ""))
    ? "fail"
    : items.length > 0
      ? "pass"
      : "unknown";
  return {
    lane: "feedback",
    status,
    lastResult,
    lastAt,
    detail: paused
      ? "Feedback kill switch is on"
      : open.length > 0
        ? `${open.length} open feedback item(s)`
        : items.length > 0
          ? `${items.length} triaged item(s), none open`
          : "No feedback ledger items recorded",
    stale: isStale(lastAt, FRESHNESS_MS.feedback, now),
  };
}

function readNightly(serves: ServeRecord[], nightly: NightlyReport | null, now: number): AgentLane {
  const live = serveMatches(serves, /nightly/);
  const lastAt = toIso(nightly?.finishedAt ?? nightly?.startedAt);
  const result = nightly?.verdict === "pass" ? "pass" : nightly?.verdict === "fail" ? "fail" : "unknown";
  const status: LaneStatus = live ? "running" : nightly ? (result === "fail" ? "idle" : "idle") : "unknown";
  const failures = nightly?.failures?.length ?? 0;
  return {
    lane: "nightly",
    status,
    lastResult: live && result === "unknown" ? "unknown" : result,
    lastAt,
    detail: live
      ? "Nightly QA batch is running"
      : nightly
        ? `Last batch ${result === "pass" ? "passed" : result === "fail" ? `failed (${failures} flow(s))` : "has no verdict"}`
        : "No nightly report recorded",
    stale: isStale(lastAt, FRESHNESS_MS.nightly, now),
  };
}

const ACTIVE_JOB_STATES = ["queued", "ready", "dispatched", "running", "prep", "implement", "gating", "landing"];

function readOrchestrator(
  state: OrchestratorState | null,
  now: number,
): { lane: AgentLane; queue: QueueItem[]; summary: OrchestratorSummary } {
  const jobs = Object.values(state?.jobs ?? {});
  const active = jobs.filter((job) => ACTIVE_JOB_STATES.includes(job.state ?? ""));
  const queued = jobs.filter((job) => job.state === "queued");
  const failed = jobs.filter((job) => ["failed", "quarantined"].includes(job.state ?? ""));
  const paused = Boolean(state?.paused);
  const lastAt = newestIso(jobs.map((job) => toIso(job.updatedAt ?? job.readyAt ?? job.enqueuedAt)));
  const status: LaneStatus = paused ? "paused" : active.length > 0 ? "running" : state ? "idle" : "unknown";
  const lastResult: LaneResult = failed.length > 0 ? "fail" : state ? "pass" : "unknown";

  const ordered = active
    .slice()
    .sort((a, b) => (a.readyAt ?? a.enqueuedAt ?? 0) - (b.readyAt ?? b.enqueuedAt ?? 0));
  const queue: QueueItem[] = ordered.map((job, index) => ({
    id: job.id ?? `${job.feature}-${job.phase}`,
    feature: job.feature ?? "unknown",
    phase: job.phase ?? "implement",
    state: job.state ?? "queued",
    priority: job.priority ?? "P3",
    order: index + 1,
    next: index === 0,
    blocker: job.reason ?? (job.state === "failed" || job.state === "quarantined" ? "failed" : null),
  }));

  const summary: OrchestratorSummary = {
    status,
    paused,
    reason: state?.paused?.reason ?? null,
    detail: state?.paused?.detail ?? null,
    since: toIso(state?.paused?.at),
    activeCount: active.length,
    queuedCount: queued.length,
    nextFeature: queue[0]?.feature ?? null,
  };

  return {
    lane: {
      lane: "orchestrator",
      status,
      lastResult,
      lastAt,
      detail: paused
        ? `Queue paused${state?.paused?.reason ? `: ${state.paused.reason}` : ""}`
        : active.length > 0
          ? `${active.length} active job(s), next ${queue[0]?.feature ?? "—"}`
          : state
            ? "Queue idle, no active jobs"
            : "No orchestrator journal recorded",
      stale: isStale(lastAt, FRESHNESS_MS.orchestrator, now),
    },
    queue,
    summary,
  };
}

/* ------------------------------------------------------------------ */
/* Timeline, metrics, controls                                         */
/* ------------------------------------------------------------------ */

function readTimeline(
  nightly: NightlyReport | null,
  events: Array<Record<string, unknown>>,
  checkpoint: AutoCheckpoint | null,
): TimelineEntry[] {
  const entries: TimelineEntry[] = [];

  for (const failure of nightly?.failures ?? []) {
    const at = toIso(nightly?.finishedAt ?? nightly?.startedAt);
    if (!at) continue;
    entries.push({
      at,
      lane: "nightly",
      kind: "failure",
      summary: `${failure.flow ?? failure.phase ?? "nightly"} failed${failure.reason ? `: ${failure.reason}` : ""}`,
      result: "fail",
    });
  }

  for (const event of events) {
    const at = toIso(event.ts ?? event.at);
    if (!at) continue;
    const type = String(event.type ?? "");
    const lane: AgentLaneKey = type === "land_lock" ? "orchestrator" : "orchestrator";
    const to = String(event.to ?? "");
    const id = String(event.id ?? event.feature ?? "job");
    if (type === "transition") {
      entries.push({
        at,
        lane,
        kind: to === "landed" ? "landing" : "transition",
        summary: `${id} ${String(event.from ?? "?")} → ${to || "?"}`,
        result: to === "failed" || to === "quarantined" ? "fail" : to === "landed" ? "pass" : "unknown",
      });
    } else if (type === "enqueue" || type === "pause" || type === "resume") {
      entries.push({
        at,
        lane,
        kind: "info",
        summary: type === "enqueue" ? `${id} enqueued (${String(event.phase ?? "job")})` : `Queue ${type}${event.reason ? `: ${event.reason}` : ""}`,
        result: "unknown",
      });
    }
  }

  if (checkpoint?.at) {
    entries.push({
      at: checkpoint.at,
      lane: "run-loop",
      kind: "info",
      summary: checkpoint.feature
        ? `${checkpoint.feature} ${checkpoint.activity ?? "activity"}`
        : "Auto-resume heartbeat",
      result: checkpoint.stop_reason ? "unknown" : "pass",
    });
  }

  return entries.sort((a, b) => Date.parse(b.at) - Date.parse(a.at)).slice(0, 25);
}

function readMetrics(state: HealState | null, nightly: NightlyReport | null): AgentMetric[] {
  const samples = state?.samples ?? [];
  const latestByName = new Map<string, { value: number; unit: string; at: string | null; source: string }>();
  for (const sample of samples) {
    if (typeof sample.value !== "number" || !Number.isFinite(sample.value)) continue;
    const name = sample.name ?? "unknown";
    const at = toIso(sample.at);
    const existing = latestByName.get(name);
    if (!existing || (at && (!existing.at || Date.parse(at) > Date.parse(existing.at)))) {
      latestByName.set(name, {
        value: sample.value,
        unit: sample.unit ?? "count",
        at,
        source: sample.source ?? "heal",
      });
    }
  }

  const metrics: AgentMetric[] = [...latestByName.entries()].map(([key, sample]) => ({
    key,
    value: sample.value,
    unit: sample.unit,
    source: sample.source,
    observedAt: sample.at,
    partial: false,
  }));

  metrics.push({
    key: "nightly_duration_ms",
    value: typeof nightly?.durationMs === "number" ? nightly.durationMs : null,
    unit: "ms",
    source: "nightly",
    observedAt: toIso(nightly?.finishedAt ?? nightly?.startedAt),
    partial: typeof nightly?.durationMs !== "number",
  });

  metrics.push({
    key: "cost_per_feature_usd",
    value: null,
    unit: "USD",
    source: "none",
    observedAt: null,
    partial: true,
  });

  return metrics;
}

function isAutonomyEnabled(root: string, config: OrchestratorConfig | null): boolean {
  if (process.env.AGENT_HARNESS_ORCHESTRATOR === "1") return true;
  return config?.enabled === true;
}

function buildBudget(config: OrchestratorConfig | null): AgentBudget {
  const perRun = typeof config?.budget?.perRunUsd === "number" ? config.budget.perRunUsd : null;
  const monthly = typeof config?.budget?.monthlyUsd === "number" ? config.budget.monthlyUsd : null;
  if (perRun === null && monthly === null) {
    return {
      configured: false,
      perRunUsd: null,
      monthlyUsd: null,
      note: "No unattended-run budget configured — cost is not attributed, so autonomous runs are not spend-guarded.",
    };
  }
  return {
    configured: true,
    perRunUsd: perRun,
    monthlyUsd: monthly,
    note: `Guard: ${perRun === null ? "no per-run cap" : `$${perRun}/run`} · ${monthly === null ? "no monthly cap" : `$${monthly}/month`}.`,
  };
}

function buildRunner(
  enabled: boolean,
  local: boolean,
  serves: ServeRecord[],
  runner: RunnerLockRecord | null,
  runnerLive: boolean,
): AgentRunner {
  if (!local) return { status: "unknown", detail: "Local runner state is unavailable in this deployed environment." };
  if (!enabled) return { status: "stopped", detail: "Autonomy is off; the queue is not being advanced." };
  if (runnerLive) {
    return {
      status: "advancing",
      detail: `One-shot runner active${runner?.pid ? ` (pid ${runner.pid})` : ""}; it advances a bounded batch, then exits. Log ${runnerLogPath("")}.`,
    };
  }
  const live = serveMatches(serves, /run-loop|auto-resume|orchestrator/);
  if (live) return { status: "advancing", detail: `Autonomous runner active${live.name ? ` (${live.name})` : ""}.` };
  if (runner) return { status: "idle", detail: `The last one-shot runner exited. Log ${runnerLogPath("")}.` };
  return { status: "idle", detail: "Autonomy is on but no runner process is active." };
}

function buildNextReason(queue: QueueItem[]): string | null {
  const next = queue.find((item) => item.next);
  if (next) return `${next.priority} · ${next.blocker ? `blocked by ${next.blocker}` : "ready"}`;
  if (queue.length > 0) return "Every queued job is waiting on approval, capacity, or a dependency.";
  return null;
}

function buildControls(local: boolean, enabled: boolean, runner: AgentRunner): ControlState[] {
  const reason = local ? null : "Local controls are unavailable in a deployed environment.";
  const autonomyReason = local && !enabled ? "Autonomy is off (enable it in .agents/orchestrator.json)." : null;
  const runReason =
    reason ??
    autonomyReason ??
    (runner.status === "advancing" ? "The runner is already active." : null);
  return [
    { key: "orchestrator-run", available: local && enabled && runner.status !== "advancing", reason: runReason, requiresConfirm: false },
    { key: "orchestrator-pause", available: local && enabled, reason: reason ?? autonomyReason, requiresConfirm: true },
    { key: "orchestrator-resume", available: local && enabled, reason: reason ?? autonomyReason, requiresConfirm: false },
    { key: "feedback-kill", available: local, reason, requiresConfirm: true },
    { key: "feedback-unkill", available: local, reason, requiresConfirm: false },
  ];
}

/* ------------------------------------------------------------------ */
/* Heal view-model                                                     */
/* ------------------------------------------------------------------ */

const HEAL_CLASSIFIED_STATES = ["detected", "classified", "reopened"];
const HEAL_BLOCKED_STATES = ["escalated", "reverted", "quarantined"];
const HEAL_CLOSED_STATES = ["closed", "resolved", "ignored"];

function healStageOf(state: string | null): HealStage {
  if (!state || HEAL_CLOSED_STATES.includes(state)) return "closed";
  if (HEAL_BLOCKED_STATES.includes(state)) return "blocked";
  if (HEAL_CLASSIFIED_STATES.includes(state)) return "classified";
  // planned / attempting / repairing / verifying / verified / landed / observing
  return "attempting";
}

function attemptSummary(item: HealItem): { attempts: number; lastAttempt: string | null } {
  if (Array.isArray(item.attempts)) {
    const last = item.attempts[item.attempts.length - 1];
    if (!last) return { attempts: 0, lastAttempt: null };
    const explicit = last.outcome ?? last.result ?? last.state ?? null;
    if (explicit) return { attempts: item.attempts.length, lastAttempt: explicit };
    if (typeof last.verification?.ok === "boolean") {
      return { attempts: item.attempts.length, lastAttempt: last.verification.ok ? "verified" : "verify failed" };
    }
    if (typeof last.ok === "boolean") {
      return { attempts: item.attempts.length, lastAttempt: last.ok ? "ok" : (last.reason || "failed") };
    }
    return { attempts: item.attempts.length, lastAttempt: null };
  }
  return { attempts: typeof item.attempts === "number" ? item.attempts : 0, lastAttempt: null };
}

/** Project heal state into the Heal tab's view-model. Board rows link a fix
 *  item to its dev-loop handoff row by heal id / signature in task+evidence;
 *  journaled features are already inside the dev loop, so they are not
 *  "ready" again. Never invents: missing state is `available: false`. */
export function buildHealView(input: {
  state: HealState | null;
  latest: HealLatest | null;
  policy: FeedbackPolicy | null;
  rows?: FactoryBoardRow[];
  journaled?: Set<string>;
  now: number;
}): HealView {
  const { state, latest, policy } = input;
  const rows = Array.isArray(input.rows) ? input.rows : [];
  const journaled = input.journaled ?? new Set<string>();
  const breakerOpen = Boolean(state?.breaker_until && Date.parse(state.breaker_until) > input.now);

  const items: HealItemView[] = (state?.items ?? [])
    .filter((item) => item && (item.id || item.title))
    .map((item) => {
      const id = item.id ?? "heal-item";
      const sig8 = item.sig8 ?? (item.signature ? item.signature.slice(0, 8) : null);
      const explicitRowId = typeof item.board_row === "string" && item.board_row.trim() ? item.board_row.trim().toUpperCase() : null;
      const match =
        (explicitRowId ? rows.find((row) => row.id.toUpperCase() === explicitRowId) : undefined) ??
        rows.find((row) => rowReferencesHeal(row, id, sig8));
      const boardFeature = match?.id ?? null;
      const stage = healStageOf(item.state ?? null);
      const { attempts, lastAttempt } = attemptSummary(item);
      const isProduct = (item.class ?? "").toLowerCase() === "product";
      return {
        id,
        source: item.source ?? null,
        kind: item.kind ?? null,
        title: item.title ?? item.error_line ?? id,
        state: item.state ?? null,
        stage,
        severity: item.severity ?? null,
        class: item.class ?? null,
        risk: item.risk ?? null,
        playbook: item.playbook ?? null,
        test: item.test ?? null,
        errorLine: item.error_line ?? null,
        occurrences: typeof item.occurrences === "number" ? item.occurrences : null,
        firstSeen: toIso(item.first_seen) ?? item.first_seen ?? null,
        lastSeen: toIso(item.last_seen) ?? item.last_seen ?? null,
        attempts,
        lastAttempt,
        boardFeature,
        readyForDev: Boolean(
          isProduct && stage === "classified" && boardFeature && !journaled.has(boardFeature.toUpperCase()),
        ),
        awaitingBoardRow: Boolean(isProduct && stage === "classified" && !boardFeature),
      };
    })
    .sort((a, b) => {
      // Actionable first: ready → blocked → attempting → classified → closed,
      // then most recently seen. Closed items trail so the tab leads with work.
      const rank = (v: HealItemView) =>
        v.readyForDev ? 0 : v.stage === "blocked" ? 1 : v.stage === "attempting" ? 2 : v.stage === "classified" ? 3 : 4;
      const byRank = rank(a) - rank(b);
      if (byRank !== 0) return byRank;
      return Date.parse(b.lastSeen ?? "") - Date.parse(a.lastSeen ?? "");
    });

  return {
    available: Boolean(state || latest),
    lastRunAt: toIso(latest?.generated_at) ?? latest?.generated_at ?? null,
    openCount: items.filter((item) => item.stage !== "closed").length,
    blockedCount: items.filter((item) => item.stage === "blocked").length,
    classifiedCount: items.filter((item) => item.stage === "classified").length,
    closedCount: items.filter((item) => item.stage === "closed").length,
    readyCount: items.filter((item) => item.readyForDev).length,
    killSwitch: Boolean(policy?.kill_switch),
    breakerUntil: breakerOpen ? (state?.breaker_until ?? null) : null,
    redMain: Boolean(state?.red_main),
    errorBudgetFrozen: Boolean(state?.error_budget_frozen),
    consecutiveFailures: state?.consecutive_failures ?? 0,
    items,
  };
}

function emptyHealView(): HealView {
  return {
    available: false,
    lastRunAt: null,
    openCount: 0,
    blockedCount: 0,
    classifiedCount: 0,
    closedCount: 0,
    readyCount: 0,
    killSwitch: false,
    breakerUntil: null,
    redMain: false,
    errorBudgetFrozen: false,
    consecutiveFailures: 0,
    items: [],
  };
}

/* ------------------------------------------------------------------ */
/* Verdict                                                             */
/* ------------------------------------------------------------------ */

function buildVerdict(lanes: AgentLane[], now: number): AgentLoopResponse["verdict"] {
  const failing = lanes.filter((lane) => lane.lastResult === "fail");
  const unknown = lanes.filter((lane) => lane.status === "unknown" || lane.lastResult === "unknown");
  const stale = lanes.filter((lane) => lane.stale && lane.status !== "running");
  const running = lanes.filter((lane) => lane.status === "running");

  const currentActivity = running.length > 0
    ? running.map((lane) => lane.lane).join(", ")
    : "idle";

  if (failing.length > 0) {
    return {
      overall: "attention",
      reason: `${failing.map((lane) => lane.lane).join(", ")} reporting a failure`,
      currentActivity,
      lastUpdated: new Date(now).toISOString(),
    };
  }
  if (unknown.length === lanes.length) {
    return {
      overall: "unknown",
      reason: "No lane has a usable local observation",
      currentActivity: "unknown",
      lastUpdated: new Date(now).toISOString(),
    };
  }
  if (stale.length > 0) {
    return {
      overall: "attention",
      reason: `${stale.map((lane) => lane.lane).join(", ")} stale or missing`,
      currentActivity,
      lastUpdated: new Date(now).toISOString(),
    };
  }
  if (unknown.length > 0) {
    return {
      overall: "attention",
      reason: `${unknown.map((lane) => lane.lane).join(", ")} unknown`,
      currentActivity,
      lastUpdated: new Date(now).toISOString(),
    };
  }
  return {
    overall: "healthy",
    reason: "All lanes reported and none failed",
    currentActivity,
    lastUpdated: new Date(now).toISOString(),
  };
}

/* ------------------------------------------------------------------ */
/* Public reader                                                       */
/* ------------------------------------------------------------------ */

const LIMITATION_MESSAGE = "Local agent-loop telemetry is not available in this deployed environment.";

function emptyLanes(): AgentLane[] {
  return AGENT_LANES.map((lane) => ({
    lane,
    status: "unknown",
    lastResult: "unknown",
    lastAt: null,
    detail: "Local telemetry unavailable",
    stale: true,
  }));
}

function deployedResponse(generatedAt: string): AgentLoopResponse {
  const lanes = emptyLanes();
  const now = Date.parse(generatedAt);
  const factory = buildFactoryView({
    now,
    jobs: [],
    events: null,
    pause: null,
    approvals: {},
    landLock: null,
  });
  return {
    environment: "deployed",
    localArtifactsAvailable: false,
    limitation: { code: "local-telemetry-unavailable", message: LIMITATION_MESSAGE },
    generatedAt,
    enabled: false,
    runner: { status: "unknown", detail: LIMITATION_MESSAGE },
    nextReason: null,
    budget: {
      configured: false,
      perRunUsd: null,
      monthlyUsd: null,
      note: "No unattended-run budget is available in a deployed environment.",
    },
    verdict: {
      overall: "unknown",
      reason: "Local telemetry unavailable",
      currentActivity: "unknown",
      lastUpdated: generatedAt,
    },
    lanes,
    heal: emptyHealView(),
    factory: {
      ...factory,
      intake: { available: false, note: LIMITATION_MESSAGE, rows: [] },
    },
    orchestrator: {
      status: "unknown",
      paused: false,
      reason: null,
      detail: null,
      since: null,
      activeCount: 0,
      queuedCount: 0,
      nextFeature: null,
    },
    timeline: [],
    queue: [],
    metrics: [],
    controls: buildControls(false, false, { status: "unknown", detail: LIMITATION_MESSAGE }),
    sources: [],
  };
}

function sourceStatus(filePath: string, value: { raw: unknown; error: string | null }): SourceStatus {
  return {
    path: sourceOf(filePath),
    available: value.raw !== null,
    error: value.error,
  };
}

/**
 * Read the current agent-loop snapshot. Never throws: a missing artifact yields
 * `unknown` for its lane, and a non-development or artifact-less checkout yields
 * the explicit deployed response with no local controls.
 */
export async function readAgentLoop(
  root: string = process.cwd(),
  options: { rows?: FactoryBoardRow[] } = {}
): Promise<AgentLoopResponse> {
  const generatedAt = new Date().toISOString();
  const now = Date.parse(generatedAt);

  let hasAgentsDir = false;
  try {
    hasAgentsDir = fs.existsSync(devRoot(root, ".agents"));
  } catch {
    hasAgentsDir = false;
  }

  // The console is a local surface even when served by a production build
  // (`next start` sets NODE_ENV=production). `BOARD_CONSOLE_LOCAL=1` is the
  // explicit opt-in the board-service unit sets on a developer machine; a
  // deployed/Vercel service still degrades.
  const localConsole =
    !process.env.VERCEL &&
    (process.env.NODE_ENV === "development" || process.env.BOARD_CONSOLE_LOCAL === "1");
  if (!localConsole || !hasAgentsDir) {
    return deployedResponse(generatedAt);
  }

  const nightlyPath = devRoot(root, ".agents", "qa-runs", "nightly", "latest.json");
  const healStatePath = devRoot(root, ".agents", "qa-runs", "heal", "state.json");
  const healLatestPath = devRoot(root, ".agents", "qa-runs", "heal", "latest.json");
  const feedbackPath = devRoot(root, ".agents", "feedback.json");
  const checkpointPath = devRoot(root, ".agents", "auto-checkpoint.json");
  const orchestratorStatePath = devRoot(root, ".serve", "orchestrator", "state.json");
  const orchestratorEventsPath = devRoot(root, ".serve", "orchestrator", "events.jsonl");
  const landLockPath = devRoot(root, ".serve", "orchestrator", "land.lock", "holder.json");
  const orchestratorConfigPath = devRoot(root, ".agents", "orchestrator.json");

  const nightly = readJsonFile(nightlyPath) as NightlyReport | null;
  const healState = readJsonFile(healStatePath) as HealState | null;
  const healLatest = readJsonFile(healLatestPath) as HealLatest | null;
  const feedbackPolicy = readJsonFile(feedbackPath) as FeedbackPolicy | null;
  const checkpoint = readJsonFile(checkpointPath) as AutoCheckpoint | null;
  const orchestratorState = readJsonFile(orchestratorStatePath) as OrchestratorState | null;
  const orchestratorConfig = readJsonFile(orchestratorConfigPath) as OrchestratorConfig | null;
  const landLock = readJsonFile(landLockPath) as LandLockRecord | null;
  const eventLog = readEventLog(orchestratorEventsPath);
  const enabled = isAutonomyEnabled(root, orchestratorConfig);

  const serves = readLiveServes(root);
  const runnerRecord = readRunnerLock(root);
  const runnerLive = isRunnerRecordLive(runnerRecord);
  const { lane: orchestratorLane, queue, summary: orchestratorSummary } = readOrchestrator(orchestratorState, now);
  const lanes: AgentLane[] = [
    readRunLoop(serves, checkpoint, runnerRecord, runnerLive, now),
    readHeal(serves, healState, healLatest, feedbackPolicy, now),
    readFeedback(healState, feedbackPolicy, now),
    readNightly(serves, nightly, now),
    orchestratorLane,
  ];

  const factory = buildFactoryView({
    now,
    jobs: Object.values(orchestratorState?.jobs ?? {}),
    events: eventLog.available ? eventLog.events : null,
    pause: orchestratorState?.paused ?? null,
    approvals: orchestratorState?.approvals ?? {},
    landLock,
    rows: options.rows,
  });

  const runner = buildRunner(enabled, true, serves, runnerRecord, runnerLive);
  return {
    environment: "development",
    localArtifactsAvailable: true,
    limitation: null,
    generatedAt,
    enabled,
    runner,
    nextReason: buildNextReason(queue),
    budget: buildBudget(orchestratorConfig),
    verdict: buildVerdict(lanes, now),
    lanes,
    heal: buildHealView({
      state: healState,
      latest: healLatest,
      policy: feedbackPolicy,
      rows: options.rows,
      journaled: new Set(
        Object.values(orchestratorState?.jobs ?? {})
          .map((job) => String(job?.feature ?? "").toUpperCase())
          .filter(Boolean),
      ),
      now,
    }),
    factory,
    orchestrator: orchestratorSummary,
    timeline: readTimeline(nightly, eventLog.events, checkpoint),
    queue,
    metrics: readMetrics(healState, nightly),
    controls: buildControls(true, enabled, runner),
    sources: [
      sourceStatus(nightlyPath, { raw: nightly, error: null }),
      sourceStatus(healStatePath, { raw: healState, error: null }),
      sourceStatus(healLatestPath, { raw: healLatest, error: null }),
      sourceStatus(feedbackPath, { raw: feedbackPolicy, error: null }),
      sourceStatus(checkpointPath, { raw: checkpoint, error: null }),
      sourceStatus(orchestratorStatePath, { raw: orchestratorState, error: null }),
      sourceStatus(orchestratorConfigPath, { raw: orchestratorConfig, error: null }),
    ],
  };
}
