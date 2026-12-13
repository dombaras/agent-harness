/**
 * Factory station view-model for the superadmin Agent Loop tab (F-399).
 *
 * Pure and read-only: callers pass the clock, the orchestrator journal, the
 * event log, approvals, and the land lock, so the ordered station board, the
 * attention scan, and the 7-day health are deterministic and unit-testable.
 * Missing history or cost is reported as `null`/`unavailable`, never zero.
 */

import { isProcessAlive, readBootId, readProcessStart } from "./agent-loop-process";
import { factoryOriginOf, rowReferencesHeal, type FactoryOrigin } from "./agent-loop-origin";

export { factoryOriginOf, rowReferencesHeal, type FactoryOrigin };

export const FACTORY_STATIONS = ["intake", "design", "implement", "verify", "land", "deploy"] as const;
export type FactoryStationKey = (typeof FACTORY_STATIONS)[number];

export type FactoryAttentionKind = "approval_required" | "paused" | "failed" | "quarantined" | "lander_stale";

/** Where a piece of work came from: see `./agent-loop-origin`. */

/** One bounded transition recorded on a job's history trail. */
export interface FactoryHistoryEntry {
  from: string;
  to: string;
  at: string | null;
  reason: string | null;
}

/** Per-feature presence flags for the standard `.agents/` design & handoff docs. */
export interface FactoryArtifactChecklist {
  intent: boolean;
  scope: boolean;
  diagnosis: boolean;
  plan: boolean;
  tests: boolean;
  qaPlan: boolean;
  handoff: boolean;
}

/** One in-flight feature at its current factory station. */
export interface FactoryItem {
  feature: string;
  phase: string;
  state: string;
  worker: string | null;
  running: boolean;
  queued: boolean;
  /** True when the job is running but its journal has not moved for `FACTORY_STALL_MS`. */
  stalled: boolean;
  /** Time since the last journal update while running; null when not running or undated. */
  stalledForMs: number | null;
  /** True for a failed design job, which a fresh `take` safely replaces. */
  retryable: boolean;
  /** True for a queued job the bounded runner can start. */
  startable: boolean;
  /** Time since the current phase job was enqueued; null when the journal has no timestamp. */
  elapsedMs: number | null;
  /** The journal's recorded wait/blocker reason, or null when none was recorded. */
  reason: string | null;
  /** Board lifecycle kind when matched to a board row. */
  boardKind?: string;
  /** Board priority when matched to a board row. */
  boardPriority?: string;
  /** Board task text when matched to a board row. */
  task?: string;
  /** Origin of the work (intake items carry it; journaled jobs default to board). */
  origin: FactoryOrigin;
  /** Heal item id (e.g. `heal-gate-3e3fc377`) when this row is a heal product. */
  healId?: string | null;
  /** Orchestrator job id when journaled; null for board-only intake items. */
  jobId: string | null;
  priority: string | null;
  risk: string | null;
  steps: string[] | null;
  step: number | null;
  attempts: number;
  retryBudget: number | null;
  branch: string | null;
  worktree: string | null;
  owned: string[];
  contracts: string[];
  dependsOn: string[];
  gate: string | null;
  landedSha: string | null;
  deploy: string | null;
  enqueuedAt: string | null;
  updatedAt: string | null;
  history: FactoryHistoryEntry[];
  artifacts: FactoryArtifactChecklist | null;
}

/** A board row the factory can admit. Kept intentionally loose: the board is
 *  the source of truth, and an unreadable row is simply not offered for intake. */
export interface FactoryBoardRow {
  id: string;
  task: string;
  priority: string;
  kind: string;
  epic: string;
  /** Board evidence text; heal/feedback provenance often lives here. */
  evidence?: string;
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

export interface FactoryIntake {
  available: boolean;
  note: string;
  /** Eligible board rows waiting to be taken into the factory. */
  rows: FactoryBoardRow[];
}

export interface FactoryView {
  refreshedAt: string;
  empty: boolean;
  stations: FactoryStation[];
  attention: FactoryAttention[];
  health: FactoryHealth;
  intake: FactoryIntake;
}

/** Raw transition entry recorded in `.serve/orchestrator/state.json`. */
export interface FactoryJobHistoryRecord {
  from?: string;
  to?: string;
  ts?: number;
  at?: string | number;
  reason?: string | null;
}

/** Minimal journal shapes the pure builder needs (loose on purpose — artifacts may drift). */
export interface FactoryJob {
  id?: string;
  feature?: string;
  phase?: string;
  state?: string;
  priority?: string;
  worker?: string | null;
  risk?: string | null;
  branch?: string | null;
  worktree?: string | null;
  baseSha?: string | null;
  owned?: string[];
  contracts?: string[];
  dependsOn?: string[];
  attempts?: number;
  retryBudget?: number;
  steps?: string[] | null;
  step?: number;
  gate?: string | Record<string, unknown> | null;
  landedSha?: string | null;
  deploy?: string | Record<string, unknown> | null;
  enqueuedAt?: number;
  readyAt?: number;
  updatedAt?: number;
  reason?: string | null;
  history?: FactoryJobHistoryRecord[];
}

export interface FactoryPause {
  reason?: string;
  detail?: string | null;
  at?: number;
}

export interface LandLockSummary {
  present: boolean;
  live: boolean;
  stale: boolean;
  holder: string | null;
  feature: string | null;
  pid: number | null;
  since: string | null;
  heartbeatAt: string | null;
}

export interface LiveServeInfo {
  name: string;
  pid: number;
  group: string | null;
  cmd: string | null;
  heavy: boolean;
  port: number | null;
  startedAt: string | null;
}

export interface AimdSummary {
  available: boolean;
  limit: number | null;
  action: string | null;
  healthyTicks: number;
  cooldownUntil: string | null;
  reasons: Array<{ code: string; detail: string }>;
}

export interface ServePidInput {
  pid?: number | string;
  name?: string;
  group?: string;
  cmd?: string;
  heavy?: boolean;
  port?: number | string;
  startedAt?: string;
  fileName?: string;
}

export interface AimdRecordInput {
  limit?: number;
  action?: string;
  healthyTicks?: number;
  cooldownUntil?: number;
  reasons?: Array<{ code?: string; detail?: string }>;
}

export interface FactoryLandLock {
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

export interface FactoryViewInput {
  now: number;
  jobs: FactoryJob[];
  /** Null means the event journal was unreadable; [] means it was read and empty. */
  events: Array<Record<string, unknown>> | null;
  pause: FactoryPause | null;
  approvals: Record<string, unknown>;
  landLock: FactoryLandLock | null;
  cost?: FactoryCost | null;
  /** Board rows for the Intake station. Undefined = board could not be read. */
  rows?: FactoryBoardRow[];
  /** Optional pre-read artifact presence map keyed by uppercased feature id. */
  artifactsByFeature?: Record<string, FactoryArtifactChecklist>;
}

const FACTORY_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
const LAND_LOCK_TTL_MS = 15 * 60 * 1000;
const MAX_HISTORY_ENTRIES = 20;
/** A running job whose journal has not moved for this long is reported as stalled. */
export const FACTORY_STALL_MS = 10 * 60 * 1000;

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

const FACTORY_INTAKE_NOTE =
  "Board rows could not be read; Intake is unavailable rather than empty.";

const FACTORY_INTAKE_EMPTY_NOTE =
  "Open and queued board rows wait here until an operator takes them into the factory.";

/** Only live board rows are candidates for intake; archived/frozen work is not. */
function intakeEligible(row: FactoryBoardRow): boolean {
  const kind = String(row.kind || "").toLowerCase();
  return kind === "open" || kind === "queued" || kind === "inprogress";
}

/** Queued rows are already allocated to a worker, so they enter the factory
 *  first; open rows follow, and rows already in progress come last. */
const FACTORY_INTAKE_ORDER: Record<string, number> = { queued: 0, open: 1, inprogress: 2 };

function intakeRank(row: FactoryBoardRow): number {
  return FACTORY_INTAKE_ORDER[String(row.kind || "").toLowerCase()] ?? FACTORY_INTAKE_ORDER.open;
}

function factoryStationOf(job: FactoryJob): FactoryStationKey | null {
  const state = job.state ?? "";
  if (state === "landing") return "land";
  if (state === "landed" || state === "deployed") return "deploy";
  return FACTORY_PHASE_TO_STATION[job.phase ?? ""] ?? null;
}

function journalTime(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string") {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
}

function stationRankOf(job: FactoryJob): number {
  const station = factoryStationOf(job);
  return station ? FACTORY_STATIONS.indexOf(station) : -1;
}

/**
 * One run = one feature, but the journal stores one job per phase. A feature
 * that failed verify can still carry the earlier `implement` job in `ready`,
 * which used to render as two rows. Keep the job furthest along the track
 * (latest `updatedAt` breaks a tie); jobs without a feature id pass through.
 */
export function selectCurrentJobs(jobs: FactoryJob[]): FactoryJob[] {
  const best = new Map<string, FactoryJob>();
  const bestRank = new Map<string, number>();
  const bestAt = new Map<string, number>();

  for (const job of jobs) {
    if (!job) continue;
    const feature = String(job.feature ?? "").trim().toUpperCase();
    if (!feature) continue;
    const rank = stationRankOf(job);
    const at = journalTime(job.updatedAt ?? job.enqueuedAt);
    const previousRank = bestRank.get(feature);
    if (
      previousRank === undefined ||
      rank > previousRank ||
      (rank === previousRank && at >= (bestAt.get(feature) ?? 0))
    ) {
      best.set(feature, job);
      bestRank.set(feature, rank);
      bestAt.set(feature, at);
    }
  }

  return jobs.filter((job) => {
    if (!job) return false;
    const feature = String(job.feature ?? "").trim().toUpperCase();
    return !feature || best.get(feature) === job;
  });
}

function factoryReasonFor(job: FactoryJob): string | null {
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

function toIsoTimestamp(value: unknown): string | null {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    return new Date(value).toISOString();
  }
  if (typeof value === "string" && value.trim() && !Number.isNaN(Date.parse(value))) {
    return new Date(value).toISOString();
  }
  return null;
}

function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((entry): entry is string => typeof entry === "string" && entry.trim().length > 0);
}

function normalizeGate(value: unknown): string | null {
  if (typeof value === "string" && value.trim()) return value.trim();
  if (value && typeof value === "object") {
    const rec = value as Record<string, unknown>;
    if (typeof rec.name === "string" && rec.name.trim()) return rec.name.trim();
    if (typeof rec.command === "string" && rec.command.trim()) return rec.command.trim();
  }
  return null;
}

function normalizeDeploy(value: unknown): string | null {
  if (typeof value === "string" && value.trim()) return value.trim();
  if (value && typeof value === "object") {
    const rec = value as Record<string, unknown>;
    if (typeof rec.target === "string" && rec.target.trim()) return rec.target.trim();
    if (typeof rec.status === "string" && rec.status.trim()) return rec.status.trim();
  }
  return null;
}

function normalizeHistory(raw: FactoryJobHistoryRecord[] | undefined): FactoryHistoryEntry[] {
  if (!Array.isArray(raw) || raw.length === 0) return [];
  return raw
    .filter((entry): entry is FactoryJobHistoryRecord => Boolean(entry && typeof entry === "object"))
    .slice(-MAX_HISTORY_ENTRIES)
    .map((entry) => ({
      from: typeof entry.from === "string" && entry.from.trim() ? entry.from.trim() : "?",
      to: typeof entry.to === "string" && entry.to.trim() ? entry.to.trim() : "?",
      at: toIsoTimestamp(entry.ts ?? entry.at),
      reason: typeof entry.reason === "string" && entry.reason.trim() ? entry.reason.trim() : null,
    }));
}

function factoryItem(
  job: FactoryJob,
  now: number,
  row?: FactoryBoardRow,
  artifacts?: FactoryArtifactChecklist | null,
): FactoryItem {
  const state = job.state ?? "queued";
  const running = FACTORY_RUNNING_STATES.includes(state);
  const enqueuedAtMs = Number(job.enqueuedAt);
  const provenance = row ? factoryOriginOf(row) : { origin: "board" as FactoryOrigin, healId: null };
  const steps = Array.isArray(job.steps) && job.steps.length > 0 ? job.steps.map(String) : null;
  const rawStep = typeof job.step === "number" && Number.isFinite(job.step) ? job.step : null;
  const step = steps ? (rawStep ?? 0) : rawStep !== null && rawStep > 0 ? rawStep : null;
  const attempts = typeof job.attempts === "number" && Number.isFinite(job.attempts) ? job.attempts : 0;
  const retryBudget =
    typeof job.retryBudget === "number" && Number.isFinite(job.retryBudget) ? job.retryBudget : null;
  /* A running job whose journal has not advanced reads as stalled: the worker is
   * alive but blocked, and the console must say so rather than show a fresh run.
   * Only `updatedAt` moves on a transition, so age from it (F-178). */
  const updatedMs = Number(job.updatedAt);
  const stalledForMs =
    running && Number.isFinite(updatedMs) && updatedMs > 0 ? Math.max(0, now - updatedMs) : null;
  const stalled = stalledForMs !== null && stalledForMs >= FACTORY_STALL_MS;
  /* `take` re-creates a design job, so only a failed design job is safely
   * retryable from the console; a failed implement job needs an operator. */
  const retryable = state === "failed" && (job.phase ?? "") === "design";
  const startable = state === "queued";

  return {
    feature: job.feature ?? "unknown",
    phase: job.phase ?? "unknown",
    state,
    worker: job.worker ?? null,
    running,
    queued: !running,
    stalled,
    stalledForMs,
    retryable,
    startable,
    elapsedMs: Number.isFinite(enqueuedAtMs) && enqueuedAtMs > 0 ? Math.max(0, now - enqueuedAtMs) : null,
    reason: running ? null : factoryReasonFor(job),
    ...(row ? { boardKind: row.kind, boardPriority: row.priority, task: row.task } : {}),
    origin: provenance.origin,
    healId: provenance.healId,
    jobId: typeof job.id === "string" && job.id.trim() ? job.id.trim() : null,
    priority:
      (typeof job.priority === "string" && job.priority.trim() ? job.priority.trim() : null) ??
      (row?.priority ? row.priority : null),
    risk: typeof job.risk === "string" && job.risk.trim() ? job.risk.trim() : null,
    steps,
    step,
    attempts,
    retryBudget,
    branch: typeof job.branch === "string" && job.branch.trim() ? job.branch.trim() : null,
    worktree: typeof job.worktree === "string" && job.worktree.trim() ? job.worktree.trim() : null,
    owned: stringList(job.owned),
    contracts: stringList(job.contracts),
    dependsOn: stringList(job.dependsOn),
    gate: normalizeGate(job.gate),
    landedSha: typeof job.landedSha === "string" && job.landedSha.trim() ? job.landedSha.trim() : null,
    deploy: normalizeDeploy(job.deploy),
    enqueuedAt: toIsoTimestamp(job.enqueuedAt),
    updatedAt: toIsoTimestamp(job.updatedAt),
    history: normalizeHistory(job.history),
    artifacts: artifacts ?? null,
  };
}

/** A board row shown at Intake before an operator takes it into the factory. */
function intakeItem(row: FactoryBoardRow, artifacts?: FactoryArtifactChecklist | null): FactoryItem {
  const { origin, healId } = factoryOriginOf(row);
  return {
    feature: row.id,
    phase: "intake",
    state: String(row.kind || "open"),
    worker: null,
    running: false,
    queued: false,
    stalled: false,
    stalledForMs: null,
    retryable: false,
    startable: false,
    elapsedMs: null,
    reason: null,
    boardKind: row.kind,
    boardPriority: row.priority,
    task: row.task,
    origin,
    healId,
    jobId: null,
    priority: row.priority ? row.priority : null,
    risk: null,
    steps: null,
    step: null,
    attempts: 0,
    retryBudget: null,
    branch: null,
    worktree: null,
    owned: [],
    contracts: [],
    dependsOn: [],
    gate: null,
    landedSha: null,
    deploy: null,
    enqueuedAt: null,
    updatedAt: null,
    history: [],
    artifacts: artifacts ?? null,
  };
}

export function isLandLockLive(rec: FactoryLandLock, now: number): boolean {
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

export function buildLandLockSummary(rec: FactoryLandLock | null, now: number): LandLockSummary {
  if (!rec) {
    return { present: false, live: false, stale: false, holder: null, feature: null, pid: null, since: null, heartbeatAt: null };
  }
  const live = isLandLockLive(rec, now);
  const pid = Number(rec.pid);
  return {
    present: true,
    live,
    stale: !live,
    holder: typeof rec.holder === "string" && rec.holder.trim() ? rec.holder.trim() : null,
    feature: typeof rec.feature === "string" && rec.feature.trim() ? rec.feature.trim() : null,
    pid: Number.isInteger(pid) && pid > 0 ? pid : null,
    since: toIsoTimestamp(rec.startedAt ?? rec.heartbeatAt),
    heartbeatAt: toIsoTimestamp(rec.heartbeatAt),
  };
}

export function buildLiveServesInfo(serves: ServePidInput[]): LiveServeInfo[] {
  return serves
    .map((record) => {
      const port = Number(record.port);
      return {
        name:
          (typeof record.name === "string" && record.name.trim() ? record.name.trim() : null) ??
          record.fileName ??
          `pid-${record.pid}`,
        pid: Number(record.pid),
        group: typeof record.group === "string" && record.group.trim() ? record.group.trim() : null,
        cmd: typeof record.cmd === "string" && record.cmd.trim() ? record.cmd.trim() : null,
        heavy: record.heavy === true,
        port: Number.isFinite(port) && port > 0 ? port : null,
        startedAt: toIsoTimestamp(record.startedAt) ?? (typeof record.startedAt === "string" ? record.startedAt : null),
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name) || a.pid - b.pid);
}

export function buildAimdSummary(aimd: AimdRecordInput | null | undefined): AimdSummary {
  if (!aimd || typeof aimd !== "object") {
    return { available: false, limit: null, action: null, healthyTicks: 0, cooldownUntil: null, reasons: [] };
  }
  const cooldown = typeof aimd.cooldownUntil === "number" && aimd.cooldownUntil > 0 ? toIsoTimestamp(aimd.cooldownUntil) : null;
  const reasons = Array.isArray(aimd.reasons)
    ? aimd.reasons
        .filter((entry): entry is { code?: string; detail?: string } => Boolean(entry && typeof entry === "object"))
        .map((entry) => ({
          code: typeof entry.code === "string" ? entry.code : "unknown",
          detail: typeof entry.detail === "string" ? entry.detail : "",
        }))
    : [];
  return {
    available: true,
    limit: typeof aimd.limit === "number" && Number.isFinite(aimd.limit) ? aimd.limit : null,
    action: typeof aimd.action === "string" && aimd.action.trim() ? aimd.action.trim() : null,
    healthyTicks: typeof aimd.healthyTicks === "number" && Number.isFinite(aimd.healthyTicks) ? aimd.healthyTicks : 0,
    cooldownUntil: cooldown,
    reasons,
  };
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
  if (input.landLock && !isLandLockLive(input.landLock, input.now)) {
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
 * and unit-testable; no harness artifact is read here.
 */
export function buildFactoryView(input: FactoryViewInput): FactoryView {
  const now = Number.isFinite(input.now) ? input.now : Date.now();
  const jobs = Array.isArray(input.jobs) ? input.jobs : [];
  const lanes = new Map<FactoryStationKey, FactoryItem[]>(FACTORY_STATIONS.map((key) => [key, []]));
  const journaled = new Set(jobs.map((job) => String(job?.feature ?? "").toUpperCase()).filter(Boolean));
  /* One row per feature: the journal keeps a job per phase, so a run that
   * failed verify also still carries its `ready` implement job. */
  const currentJobs = selectCurrentJobs(
    jobs.filter((job) => job && job.state !== "done"),
  );

  const rows = Array.isArray(input.rows) ? input.rows : [];
  const rowByFeature = new Map<string, FactoryBoardRow>();
  for (const row of rows) {
    if (row?.id) rowByFeature.set(String(row.id).toUpperCase(), row);
  }

  const artifactsByFeature = input.artifactsByFeature ?? {};
  const artifactsFor = (feature: string | undefined): FactoryArtifactChecklist | null => {
    if (!feature) return null;
    return artifactsByFeature[feature.toUpperCase()] ?? artifactsByFeature[feature] ?? null;
  };

  for (const job of currentJobs) {
    if (!job) continue;
    const station = factoryStationOf(job);
    if (station) {
      const matchedRow = job.feature ? rowByFeature.get(String(job.feature).toUpperCase()) : undefined;
      lanes.get(station)?.push(factoryItem(job, now, matchedRow, artifactsFor(job.feature)));
    }
  }

  /* Board rows are the factory's front door. Rows already carrying an
   * orchestrator job are excluded so the same feature never appears twice.
   * Queued rows (already allocated in the Development tab) are listed first. */
  const intakeRows = rows
    .filter((row) => row && row.id && intakeEligible(row) && !journaled.has(String(row.id).toUpperCase()))
    .sort((a, b) => intakeRank(a) - intakeRank(b));
  for (const row of intakeRows) lanes.get("intake")?.push(intakeItem(row, artifactsFor(row.id)));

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
    intake: {
      available: Array.isArray(input.rows),
      note: Array.isArray(input.rows) ? FACTORY_INTAKE_EMPTY_NOTE : FACTORY_INTAKE_NOTE,
      rows: intakeRows,
    },
  };
}
