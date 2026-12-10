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

export const AGENT_LANES = ["run-loop", "heal", "feedback", "nightly", "orchestrator"] as const;
export type AgentLaneKey = (typeof AGENT_LANES)[number];

export const FACTORY_STATIONS = ["intake", "design", "implement", "verify", "land", "deploy"] as const;
export type FactoryStationKey = (typeof FACTORY_STATIONS)[number];

export type FactoryAttentionKind = "approval_required" | "paused" | "failed" | "quarantined" | "lander_stale";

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
  key: "orchestrator-pause" | "orchestrator-resume" | "feedback-kill" | "feedback-unkill";
  available: boolean;
  reason: string | null;
  requiresConfirm: boolean;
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

/** One in-flight feature at its current factory station. */
export interface FactoryItem {
  feature: string;
  phase: string;
  state: string;
  worker: string | null;
  running: boolean;
  queued: boolean;
  /** Time since the current phase job was enqueued; null when the journal has no timestamp. */
  elapsedMs: number | null;
  /** The journal's recorded wait/blocker reason, or null when none was recorded. */
  reason: string | null;
}

export interface FactoryStation {
  key: FactoryStationKey;
  label: string;
  items: FactoryItem[];
}

export interface FactoryAttention {
  kind: FactoryAttentionKind;
  feature: string | null;
  reason: string;
}

export interface FactoryCost {
  status: "available" | "unavailable";
  amount?: number;
  currency?: string;
  coverage: { attributedFeatures: number; note: string };
}

export interface FactoryHealth {
  window: "7d";
  windowMs: number;
  /** Null (not zero) when the event journal could not be read. */
  sampleSize: number | null;
  throughput: number | null;
  medianCycleMs: number | null;
  retries: number | null;
  failures: number | null;
  cost: FactoryCost;
}

export interface FactoryView {
  refreshedAt: string;
  empty: boolean;
  stations: FactoryStation[];
  attention: FactoryAttention[];
  health: FactoryHealth;
  /** Board-only intake rows are not readable from local harness artifacts. */
  intake: { available: boolean; note: string };
}

export interface AgentLoopResponse {
  environment: "development" | "deployed";
  localArtifactsAvailable: boolean;
  limitation: AgentLoopLimitation | null;
  generatedAt: string;
  verdict: {
    overall: OverallVerdict;
    reason: string;
    currentActivity: string;
    lastUpdated: string;
  };
  lanes: AgentLane[];
  factory: FactoryView;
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

interface HealItem {
  source?: string;
  state?: string;
  severity?: string;
  signature?: string;
  last_seen?: string;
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

function devRoot(...segments: string[]): string {
  return path.join(process.cwd(), ...segments);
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

function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 1) return false;
  try {
    process.kill(pid, 0);
  } catch (error) {
    // EPERM means the pid exists but belongs to another user — still alive.
    return (error as NodeJS.ErrnoException)?.code === "EPERM";
  }
  if (process.platform === "linux") {
    try {
      const stat = fs.readFileSync(`/proc/${pid}/stat`, "utf8");
      const close = stat.lastIndexOf(")");
      const state = close >= 0 ? stat.slice(close + 2).split(" ")[0] : "";
      if (state === "Z") return false;
    } catch {
      /* /proc unavailable — kill(0) remains authoritative */
    }
  }
  return true;
}

function readBootId(): string | null {
  try {
    return fs.readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim() || null;
  } catch {
    return null;
  }
}

function readProcessStart(pid: number): string | null {
  try {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, "utf8");
    const close = stat.lastIndexOf(")");
    if (close < 0) return null;
    return stat.slice(close + 2).split(" ")[19] || null;
  } catch {
    return null;
  }
}

function readLiveServes(): ServeRecord[] {
  const dir = devRoot(".serve");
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

function readRunLoop(serves: ServeRecord[], checkpoint: AutoCheckpoint | null, now: number): AgentLane {
  const live = serveMatches(serves, /run-loop|auto-resume|finalize|runner/);
  const lastAt = newestIso([checkpoint?.at ?? null, live?.startedAt ?? null]);
  const running = Boolean(live);
  const status: LaneStatus = running ? "running" : checkpoint ? "idle" : "unknown";
  const detail = running
    ? `Runner process active${live?.name ? ` (${live.name})` : ""}`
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

function readOrchestrator(state: OrchestratorState | null, now: number): { lane: AgentLane; queue: QueueItem[] } {
  const jobs = Object.values(state?.jobs ?? {});
  const active = jobs.filter((job) => ACTIVE_JOB_STATES.includes(job.state ?? ""));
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

function buildControls(local: boolean): ControlState[] {
  const reason = local ? null : "Local controls are unavailable in a deployed environment.";
  return [
    { key: "orchestrator-pause", available: local, reason, requiresConfirm: true },
    { key: "orchestrator-resume", available: local, reason, requiresConfirm: false },
    { key: "feedback-kill", available: local, reason, requiresConfirm: true },
    { key: "feedback-unkill", available: local, reason, requiresConfirm: false },
  ];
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
/* Factory station view (F-399, ported from the harness F-133 model)   */
/* ------------------------------------------------------------------ */

const FACTORY_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
const LAND_LOCK_TTL_MS = 15 * 60 * 1000;

const FACTORY_STATION_LABELS: Record<FactoryStationKey, string> = {
  intake: "Intake",
  design: "Design",
  implement: "Implement",
  verify: "Verify",
  land: "Land",
  deploy: "Deploy",
};

const FACTORY_PHASE_TO_STATION: Record<string, FactoryStationKey> = {
  intake: "intake",
  prep: "design",
  design: "design",
  implement: "implement",
  verify: "verify",
  land: "land",
  deploy: "deploy",
};

const FACTORY_RUNNING_STATES = ["admitted", "running", "landing"];
const FACTORY_TERMINAL_STATES = ["done", "quarantined"];

const FACTORY_INTAKE_NOTE =
  "Board-only intake rows are not readable from local harness artifacts; the orchestrator journal is the local source.";

export interface FactoryViewInput {
  now: number;
  jobs: OrchestratorJob[];
  /** Null means the event journal was unreadable; [] means it was read and empty. */
  events: Array<Record<string, unknown>> | null;
  pause: OrchestratorState["paused"];
  approvals: Record<string, unknown>;
  landLock: LandLockRecord | null;
  cost?: FactoryCost | null;
}

function factoryStationOf(job: OrchestratorJob): FactoryStationKey | null {
  const state = job.state ?? "";
  if (state === "landing") return "land";
  if (state === "landed" || state === "deployed") return "deploy";
  return FACTORY_PHASE_TO_STATION[job.phase ?? ""] ?? null;
}

function factoryReasonFor(job: OrchestratorJob): string | null {
  const recorded = typeof job.reason === "string" && job.reason.trim() ? job.reason.trim() : null;
  if (job.state === "retry_wait") return `waiting to retry: ${recorded ?? "scheduled"}`;
  if (job.state === "failed") return recorded ?? "job failed";
  if (job.state === "ready") return recorded ?? "ready; waiting for the next phase";
  if (job.state === "landed" || job.state === "deployed") {
    return recorded ?? `${job.state}; waiting for the next phase`;
  }
  if (job.state === "paused") return recorded ?? "job paused";
  return recorded;
}

function factoryItem(job: OrchestratorJob, now: number): FactoryItem {
  const state = job.state ?? "queued";
  const running = FACTORY_RUNNING_STATES.includes(state);
  const enqueuedAt = Number(job.enqueuedAt);
  return {
    feature: job.feature ?? "unknown",
    phase: job.phase ?? "unknown",
    state,
    worker: job.worker ?? null,
    running,
    queued: !running,
    elapsedMs: Number.isFinite(enqueuedAt) && enqueuedAt > 0 ? Math.max(0, now - enqueuedAt) : null,
    reason: running ? null : factoryReasonFor(job),
  };
}

function landLockLive(rec: LandLockRecord, now: number): boolean {
  if (typeof rec.live === "boolean") return rec.live;
  if (rec.status && typeof rec.status.live === "boolean") return rec.status.live;

  const pid = Number(rec.pid);
  if (!Number.isInteger(pid) || pid <= 1) return false;
  if (!isProcessAlive(pid)) return false;
  if (rec.bootId) {
    const bootId = readBootId();
    if (bootId && rec.bootId !== bootId) return false;
    const procStart = readProcessStart(pid);
    if (procStart && rec.procStart && procStart !== rec.procStart) return false;
  }
  const heartbeat = Number(rec.heartbeatAt ?? rec.startedAt);
  const ttlMs = Number.isFinite(Number(rec.ttlMs)) && Number(rec.ttlMs) > 0 ? Number(rec.ttlMs) : LAND_LOCK_TTL_MS;
  if (!Number.isFinite(heartbeat) || heartbeat <= 0) return false;
  return now - heartbeat < ttlMs;
}

function factoryAttention(input: FactoryViewInput): FactoryAttention[] {
  const items: FactoryAttention[] = [];
  for (const job of input.jobs ?? []) {
    if (!job) continue;
    if (job.phase === "design" && job.state !== "done" && job.state !== "quarantined") {
      const highRisk = String(job.risk ?? "").toLowerCase() === "high";
      const approvalKey = `${String(job.feature ?? "").toUpperCase()}:plan`;
      if (highRisk && !(input.approvals ?? {})[approvalKey]) {
        items.push({
          kind: "approval_required",
          feature: job.feature ?? null,
          reason: `high-risk plan needs explicit approval: orchestrator approve --feature ${job.feature ?? "unknown"} --kind plan`,
        });
      }
    }
    if (job.state === "failed") {
      items.push({
        kind: "failed",
        feature: job.feature ?? null,
        reason: job.reason || "job failed",
      });
    }
    if (job.state === "quarantined") {
      items.push({
        kind: "quarantined",
        feature: job.feature ?? null,
        reason: job.reason || "quarantined for a human",
      });
    }
  }
  const pause = input.pause;
  if (pause && pause.reason) {
    items.push({
      kind: "paused",
      feature: null,
      reason: `scheduler paused: ${pause.reason}${pause.detail ? ` (${pause.detail})` : ""}`,
    });
  }
  if (input.landLock && !landLockLive(input.landLock, input.now)) {
    const feature = input.landLock.feature ?? null;
    items.push({
      kind: "lander_stale",
      feature,
      reason: `lander lease for ${feature ?? "unknown"} is stale; retry the land step`,
    });
  }
  return items;
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = values.slice().sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
}

function unavailableFactoryCost(): FactoryCost {
  return {
    status: "unavailable",
    coverage: { attributedFeatures: 0, note: "no session-to-feature cost attribution available" },
  };
}

function normalizeFactoryCost(cost: FactoryCost | null | undefined): FactoryCost {
  if (!cost || cost.status !== "available") return unavailableFactoryCost();
  return {
    ...cost,
    coverage: cost.coverage ?? { attributedFeatures: 0, note: "cost reported without coverage detail" },
  };
}

function buildFactoryHealth(events: Array<Record<string, unknown>> | null, now: number, cost?: FactoryCost | null): FactoryHealth {
  const normalizedCost = normalizeFactoryCost(cost);
  if (events === null) {
    return {
      window: "7d",
      windowMs: FACTORY_WINDOW_MS,
      sampleSize: null,
      throughput: null,
      medianCycleMs: null,
      retries: null,
      failures: null,
      cost: normalizedCost,
    };
  }

  const windowStart = now - FACTORY_WINDOW_MS;
  const enqueued = new Map<string, number>();
  for (const event of events) {
    if (!event || event.type !== "enqueue") continue;
    const key = String(event.id ?? event.feature ?? "");
    const ts = Number(event.ts);
    if (!key || !Number.isFinite(ts) || enqueued.has(key)) continue;
    enqueued.set(key, ts);
  }

  const cycles: number[] = [];
  let retries = 0;
  let failures = 0;
  for (const event of events) {
    const ts = Number(event?.ts);
    if (!event || !Number.isFinite(ts) || ts < windowStart || ts > now) continue;
    if (event.type !== "transition") continue;
    const key = String(event.id ?? event.feature ?? "");
    if (event.to === "done") {
      const start = enqueued.get(key);
      if (Number.isFinite(start) && ts >= (start as number)) cycles.push(ts - (start as number));
    } else if (event.to === "retry_wait") {
      retries += 1;
    } else if (event.to === "failed") {
      failures += 1;
    }
  }

  return {
    window: "7d",
    windowMs: FACTORY_WINDOW_MS,
    sampleSize: cycles.length,
    throughput: cycles.length,
    medianCycleMs: median(cycles),
    retries,
    failures,
    cost: normalizedCost,
  };
}

/**
 * Pure factory view-model builder. Callers pass every input and the clock, so
 * the ordered station board, attention scan, and 7-day health are deterministic
 * and unit-testable; no disk access happens here.
 */
export function buildFactoryView(input: FactoryViewInput): FactoryView {
  const now = Number.isFinite(input.now) ? input.now : Date.now();
  const jobs = Array.isArray(input.jobs) ? input.jobs : [];
  const lanes = new Map<FactoryStationKey, FactoryItem[]>(FACTORY_STATIONS.map((key) => [key, []]));

  for (const job of jobs) {
    if (!job || FACTORY_TERMINAL_STATES.includes(job.state ?? "")) continue;
    const station = factoryStationOf(job);
    if (station) lanes.get(station)?.push(factoryItem(job, now));
  }

  const stations: FactoryStation[] = FACTORY_STATIONS.map((key) => ({
    key,
    label: FACTORY_STATION_LABELS[key],
    items: lanes.get(key) ?? [],
  }));

  return {
    refreshedAt: new Date(now).toISOString(),
    empty: stations.every((station) => station.items.length === 0),
    stations,
    attention: factoryAttention(input),
    health: buildFactoryHealth(input.events ?? null, now, input.cost),
    intake: { available: false, note: FACTORY_INTAKE_NOTE },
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
    verdict: {
      overall: "unknown",
      reason: "Local telemetry unavailable",
      currentActivity: "unknown",
      lastUpdated: generatedAt,
    },
    lanes,
    factory: {
      ...factory,
      intake: { available: false, note: LIMITATION_MESSAGE },
    },
    timeline: [],
    queue: [],
    metrics: [],
    controls: buildControls(false),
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
export async function readAgentLoop(): Promise<AgentLoopResponse> {
  const generatedAt = new Date().toISOString();
  const now = Date.parse(generatedAt);

  let hasAgentsDir = false;
  try {
    hasAgentsDir = fs.existsSync(devRoot(".agents"));
  } catch {
    hasAgentsDir = false;
  }

  const isDevelopment = process.env.NODE_ENV === "development" && !process.env.VERCEL;
  if (!isDevelopment || !hasAgentsDir) {
    return deployedResponse(generatedAt);
  }

  const nightlyPath = devRoot(".agents", "qa-runs", "nightly", "latest.json");
  const healStatePath = devRoot(".agents", "qa-runs", "heal", "state.json");
  const healLatestPath = devRoot(".agents", "qa-runs", "heal", "latest.json");
  const feedbackPath = devRoot(".agents", "feedback.json");
  const checkpointPath = devRoot(".agents", "auto-checkpoint.json");
  const orchestratorStatePath = devRoot(".serve", "orchestrator", "state.json");
  const orchestratorEventsPath = devRoot(".serve", "orchestrator", "events.jsonl");
  const landLockPath = devRoot(".serve", "orchestrator", "land.lock", "holder.json");

  const nightly = readJsonFile(nightlyPath) as NightlyReport | null;
  const healState = readJsonFile(healStatePath) as HealState | null;
  const healLatest = readJsonFile(healLatestPath) as HealLatest | null;
  const feedbackPolicy = readJsonFile(feedbackPath) as FeedbackPolicy | null;
  const checkpoint = readJsonFile(checkpointPath) as AutoCheckpoint | null;
  const orchestratorState = readJsonFile(orchestratorStatePath) as OrchestratorState | null;
  const landLock = readJsonFile(landLockPath) as LandLockRecord | null;
  const eventLog = readEventLog(orchestratorEventsPath);

  const serves = readLiveServes();
  const { lane: orchestratorLane, queue } = readOrchestrator(orchestratorState, now);
  const lanes: AgentLane[] = [
    readRunLoop(serves, checkpoint, now),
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
  });

  return {
    environment: "development",
    localArtifactsAvailable: true,
    limitation: null,
    generatedAt,
    verdict: buildVerdict(lanes, now),
    lanes,
    factory,
    timeline: readTimeline(nightly, eventLog.events, checkpoint),
    queue,
    metrics: readMetrics(healState, nightly),
    controls: buildControls(true),
    sources: [
      sourceStatus(nightlyPath, { raw: nightly, error: null }),
      sourceStatus(healStatePath, { raw: healState, error: null }),
      sourceStatus(healLatestPath, { raw: healLatest, error: null }),
      sourceStatus(feedbackPath, { raw: feedbackPolicy, error: null }),
      sourceStatus(checkpointPath, { raw: checkpoint, error: null }),
      sourceStatus(orchestratorStatePath, { raw: orchestratorState, error: null }),
    ],
  };
}
