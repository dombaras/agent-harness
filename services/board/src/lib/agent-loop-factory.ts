/**
 * Factory station view-model for the superadmin Agent Loop tab (F-399).
 *
 * Pure and read-only: callers pass the clock, the orchestrator journal, the
 * event log, approvals, and the land lock, so the ordered station board, the
 * attention scan, and the 7-day health are deterministic and unit-testable.
 * Missing history or cost is reported as `null`/`unavailable`, never zero.
 */

import { isProcessAlive, readBootId, readProcessStart } from "./agent-loop-process";

export const FACTORY_STATIONS = ["intake", "design", "implement", "verify", "land", "deploy"] as const;
export type FactoryStationKey = (typeof FACTORY_STATIONS)[number];

export type FactoryAttentionKind = "approval_required" | "paused" | "failed" | "quarantined" | "lander_stale";

/** Where a piece of work came from: written by a human on the board, produced
 *  by the heal loop as a fix item, or produced by the feedback loop. Heal and
 *  feedback products become board rows (tagged in their task/evidence) and then
 *  enter the dev loop at Intake — the origin tag keeps that lineage visible. */
export type FactoryOrigin = "board" | "heal" | "feedback";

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
  /** Board lifecycle kind when this card came from the board (intake). */
  boardKind?: string;
  /** Board priority when this card came from the board (intake). */
  boardPriority?: string;
  /** Board task text when this card came from the board (intake). */
  task?: string;
  /** Origin of the work (intake items carry it; journaled jobs default to board). */
  origin: FactoryOrigin;
  /** Heal item id (e.g. `heal-gate-3e3fc377`) when this row is a heal product. */
  healId?: string | null;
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

/** Derive a board row's origin from the markers heal/feedback stamp into the
 *  task or evidence (`[heal:gate:3e3fc377]`, `[feedback:ci:…]`,
 *  `evidence: recurrence of heal-gate-3e3fc377`). */
export function factoryOriginOf(row: Pick<FactoryBoardRow, "task" | "evidence">): { origin: FactoryOrigin; healId: string | null } {
  const text = `${row.task ?? ""} ${row.evidence ?? ""}`;
  // Heal ids appear literally (`heal-gate-3e3fc377`) or in the bracket form
  // (`[heal:gate:3e3fc377]`) — reconstruct the id from the bracket form.
  const bracket = /\[heal:([a-z]+):([0-9a-f]{6,})/i.exec(text);
  const healId =
    /heal-[a-z]+-[0-9a-f]{6,}/i.exec(text)?.[0] ?? (bracket ? `heal-${bracket[1].toLowerCase()}-${bracket[2].toLowerCase()}` : null);
  if (/\[heal[\s:\]/]/i.test(text) || healId) return { origin: "heal", healId };
  if (/\[feedback:/i.test(text)) return { origin: "feedback", healId: null };
  return { origin: "board", healId: null };
}

/** True when the row's text references a heal item by id or signature prefix. */
export function rowReferencesHeal(row: Pick<FactoryBoardRow, "task" | "evidence">, healId: string, sig8?: string | null): boolean {
  const text = `${row.task ?? ""} ${row.evidence ?? ""}`;
  if (healId && text.includes(healId)) return true;
  if (sig8 && text.toLowerCase().includes(sig8.toLowerCase())) return true;
  return false;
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

/** Minimal journal shapes the pure builder needs (loose on purpose — artifacts may drift). */
export interface FactoryJob {
  feature?: string;
  phase?: string;
  state?: string;
  worker?: string | null;
  risk?: string | null;
  enqueuedAt?: number;
  reason?: string | null;
}

export interface FactoryPause {
  reason?: string;
  detail?: string | null;
  at?: number;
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
}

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

function factoryItem(job: FactoryJob, now: number): FactoryItem {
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
    origin: "board",
    healId: null,
  };
}

/** A board row shown at Intake before an operator takes it into the factory. */
function intakeItem(row: FactoryBoardRow): FactoryItem {
  const { origin, healId } = factoryOriginOf(row);
  return {
    feature: row.id,
    phase: "intake",
    state: String(row.kind || "open"),
    worker: null,
    running: false,
    queued: false,
    elapsedMs: null,
    reason: null,
    boardKind: row.kind,
    boardPriority: row.priority,
    task: row.task,
    origin,
    healId,
  };
}

function landLockLive(rec: FactoryLandLock, now: number): boolean {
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
 * and unit-testable; no harness artifact is read here.
 */
export function buildFactoryView(input: FactoryViewInput): FactoryView {
  const now = Number.isFinite(input.now) ? input.now : Date.now();
  const jobs = Array.isArray(input.jobs) ? input.jobs : [];
  const lanes = new Map<FactoryStationKey, FactoryItem[]>(FACTORY_STATIONS.map((key) => [key, []]));
  const journaled = new Set(jobs.map((job) => String(job?.feature ?? "").toUpperCase()).filter(Boolean));

  for (const job of jobs) {
    if (!job || FACTORY_TERMINAL_STATES.includes(job.state ?? "")) continue;
    const station = factoryStationOf(job);
    if (station) lanes.get(station)?.push(factoryItem(job, now));
  }

  /* Board rows are the factory's front door. Rows already carrying an
   * orchestrator job are excluded so the same feature never appears twice.
   * Queued rows (already allocated in the Development tab) are listed first. */
  const rows = Array.isArray(input.rows) ? input.rows : [];
  const intakeRows = rows
    .filter((row) => row && row.id && intakeEligible(row) && !journaled.has(String(row.id).toUpperCase()))
    .sort((a, b) => intakeRank(a) - intakeRank(b));
  for (const row of intakeRows) lanes.get("intake")?.push(intakeItem(row));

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
