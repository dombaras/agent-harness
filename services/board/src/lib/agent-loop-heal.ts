/**
 * Self-healing loop view-model & artifact readers (F-168 / F-169 / F-173).
 *
 * Extracted from `agent-loop.ts` so both modules remain focused and well under
 * the 1000-line quality ceiling. Reads `.agents/heal.json`, evaluates the 6
 * implemented signal sources (`nightly`, `gate`, `doctor`, `drift`, `ci`, `uat`)
 * against `heal-sources.js` freshness rules, parses the latest HHI/SLO
 * scorecard with containment checks, and cross-links active Dev Loop jobs.
 */

import fs from "node:fs";
import path from "node:path";
import {
  rowReferencesHeal,
  type FactoryBoardRow,
  type FactoryStationKey,
  type FactoryView,
} from "./agent-loop-factory";

export const HEAL_SOURCES = ["nightly", "gate", "doctor", "drift", "ci", "uat"] as const;
export type HealSourceKey = (typeof HEAL_SOURCES)[number];
export type HealSourceStatus = "fresh" | "stale" | "missing" | "invalid" | "unconfigured";
export type HealPolicyMode = "observe" | "assist" | "auto" | "off" | "unknown";

/** Heal pipeline stage a fix item sits in. Closed items are shown (recently)
 *  but are not actionable; blocked items need a human. */
export type HealStage = "classified" | "attempting" | "blocked" | "closed";

export interface HealGuards {
  killSwitch: boolean;
  redMain: boolean;
  errorBudgetFrozen: boolean;
  consecutiveFailures: number;
  breakerUntil: string | null;
}

export interface HealSourceFreshness {
  source: HealSourceKey;
  status: HealSourceStatus;
  artifact: string;
  artifactExists: boolean;
  updatedAt: string | null;
  lastSignalAt: string | null;
  ageMs: number | null;
  maxAgeSec: number;
  error: string | null;
}

export interface HealScorecardRow {
  id: string;
  label: string;
  value: number | null;
  baseline: number | null;
  delta: number | null;
  target: number | null;
  unit: string;
  direction: "up" | "down";
  source: string;
}

export interface HealTopDriver {
  id: string;
  label: string;
  value: number | null;
  target: number | null;
  burn: number | null;
  infinite: boolean;
}

export interface HealScorecard {
  generatedAt: string | null;
  hhi: number | null;
  trend: number | null;
  windowDays: number | null;
  sampleCount: number | null;
  safetyViolation: boolean;
  topDriver: HealTopDriver | null;
  observedCount: number;
  totalCount: number;
  rows: HealScorecardRow[];
}

export interface HealAttemptDetail {
  id: string | null;
  action: string | null;
  playbook: string | null;
  outcome: string | null;
  summary: string | null;
  ok: boolean | null;
  verified: boolean | null;
  at: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  durationMs: number | null;
}

export interface HealDevStatus {
  station: FactoryStationKey;
  stationLabel: string;
  phase: string;
  state: string;
  feature: string;
  running: boolean;
  worker: string | null;
  elapsedMs: number | null;
}

/** One heal-loop product: a detected failure (gate/doctor/nightly/ci/uat/human)
 *  classified for repair. `boardFeature` is the matched live board row heal
 *  promoted it to — that row is the handoff into the dev loop. */
export interface HealItemView {
  id: string;
  signature: string | null;
  source: string | null;
  kind: string | null;
  title: string;
  state: string | null;
  stage: HealStage;
  severity: string | null;
  /** Classification: `product` fixes become board rows for the dev loop. */
  class: string | null;
  risk: string | null;
  riskReason: string | null;
  tier: string | null;
  playbook: string | null;
  test: string | null;
  repro: string | null;
  errorLine: string | null;
  errorSnippet: string | null;
  evidencePointer: string | null;
  occurrences: number | null;
  firstSeen: string | null;
  lastSeen: string | null;
  attempts: number;
  attemptHistory: HealAttemptDetail[];
  /** Outcome of the most recent repair attempt, when recorded. */
  lastAttempt: string | null;
  /** Board row this fix item was promoted to (matched live board row), if any. */
  boardFeature: string | null;
  /** Linked board row id (matched live row or explicit `board_row` field). */
  boardRow: string | null;
  /** Live Dev Loop station info when the linked board row is active in Dev. */
  devStatus: HealDevStatus | null;
  /** Classified product fix whose board row is waiting at dev Intake (not yet
   *  journaled): an operator can take it into the dev loop right now. */
  readyForDev: boolean;
  /** Classified product fix with no board row yet (promotion pending). */
  awaitingBoardRow: boolean;
}

/** Heal-loop view-model: policy, guards, sources, scorecard, handoff queue & items.
 *  F-173 fields are always populated by the server (`buildHealView` / `emptyHealView`)
 *  and typed optional on the wire shape so legacy/rolling clients stay type-safe. */
export interface HealView {
  available: boolean;
  mode?: HealPolicyMode;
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
  guards?: HealGuards;
  sources?: HealSourceFreshness[];
  scorecard?: HealScorecard | null;
  handoffQueue?: HealItemView[];
  items: HealItemView[];
}

/* ------------------------------------------------------------------ */
/* Loose on-disk artifact shapes                                       */
/* ------------------------------------------------------------------ */

export interface HealAttemptRecord {
  id?: string;
  action?: string;
  playbook?: string;
  state?: string;
  outcome?: string;
  result?: string;
  summary?: string;
  ok?: boolean | null;
  exit_code?: number | null;
  reason?: string | null;
  at?: string;
  started_at?: string | null;
  finished_at?: string | null;
  startedAt?: string | null;
  finishedAt?: string | null;
  duration_ms?: number | null;
  durationMs?: number | null;
  verification?: { ok?: boolean };
}

export interface HealEvidenceRecord {
  kind?: string;
  pointer?: string | null;
  text?: string | null;
}

export interface HealItemRecord {
  id?: string;
  sig8?: string;
  source?: string;
  kind?: string;
  title?: string;
  test?: string;
  repro?: string;
  error_line?: string;
  state?: string;
  severity?: string;
  class?: string;
  risk?: string;
  risk_reason?: string;
  tier?: string;
  playbook?: string;
  board_row?: string | null;
  evidence_pointer?: string | null;
  evidence?: HealEvidenceRecord[];
  occurrences?: number;
  first_seen?: string;
  signature?: string;
  last_seen?: string;
  attempts?: HealAttemptRecord[] | number;
}

export interface HealState {
  items?: HealItemRecord[];
  samples?: Array<{ at?: string; source?: string; name?: string; value?: number; unit?: string; ok?: boolean | null }>;
  red_main?: boolean;
  error_budget_frozen?: boolean;
  consecutive_failures?: number;
  breaker_until?: string | null;
}

export interface HealLatest {
  stamp?: string;
  generated_at?: string;
  hhi?: number | null;
  report?: string | null;
}

export interface FeedbackPolicy {
  kill_switch?: boolean;
  mode?: string;
}

export interface HealPolicyConfig {
  mode?: string;
  sources?: string[];
  source_freshness_sec?: Record<string, number>;
  kill_switch?: boolean;
}

export interface HealViewInput {
  state: HealState | null;
  latest: HealLatest | null;
  policy: FeedbackPolicy | null;
  healPolicy?: HealPolicyConfig | null;
  rows?: FactoryBoardRow[];
  journaled?: Set<string>;
  factory?: FactoryView | null;
  devStatusByFeature?: Map<string, HealDevStatus> | Record<string, HealDevStatus>;
  sources?: HealSourceFreshness[];
  scorecard?: HealScorecard | null;
  now: number;
}

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

const FUTURE_SKEW_MS = 5 * 60 * 1000;
const ERROR_SNIPPET_MAX = 240;

const HEAL_CLASSIFIED_STATES = ["detected", "classified", "reopened"];
const HEAL_BLOCKED_STATES = ["escalated", "reverted", "quarantined"];
const HEAL_CLOSED_STATES = ["closed", "resolved", "ignored"];
const VALID_MODES = new Set<string>(["observe", "assist", "auto", "off"]);

const SOURCE_META: Record<HealSourceKey, { artifact: string; defaultMaxAgeSec: number }> = {
  nightly: { artifact: ".agents/qa-runs/nightly/latest.json", defaultMaxAgeSec: 48 * 3600 },
  gate: { artifact: ".agents/qa-runs/gates/ledger.jsonl", defaultMaxAgeSec: 7 * 86400 },
  doctor: { artifact: ".agents/qa-runs/doctor/latest.json", defaultMaxAgeSec: 24 * 3600 },
  drift: { artifact: ".agents/qa-runs/doctor/latest.json", defaultMaxAgeSec: 24 * 3600 },
  ci: { artifact: ".agents/qa-runs/ci/latest.json", defaultMaxAgeSec: 6 * 3600 },
  uat: { artifact: ".agents/qa-runs/uat/latest.json", defaultMaxAgeSec: 6 * 3600 },
};

function toIso(value: unknown): string | null {
  if (typeof value === "number" && Number.isFinite(value)) return new Date(value).toISOString();
  if (typeof value === "string" && value.trim() && !Number.isNaN(Date.parse(value))) {
    return new Date(value).toISOString();
  }
  return null;
}

function firstParseableIso(candidates: unknown[]): string | null {
  for (const candidate of candidates) {
    const iso = toIso(candidate);
    if (iso) return iso;
  }
  return null;
}

function safeRealpath(target: string): string | null {
  try {
    return fs.realpathSync(target);
  } catch {
    return null;
  }
}

function isContained(realBase: string, realTarget: string): boolean {
  return realTarget === realBase || realTarget.startsWith(realBase + path.sep);
}

function normalizeMode(value: unknown): HealPolicyMode {
  if (typeof value === "string") {
    const lowered = value.trim().toLowerCase();
    if (VALID_MODES.has(lowered)) return lowered as HealPolicyMode;
  }
  return "unknown";
}

function truncateSnippet(raw: string | null): string | null {
  if (!raw) return null;
  const cleaned = raw.replace(/\s+/g, " ").trim();
  if (!cleaned) return null;
  return cleaned.length <= ERROR_SNIPPET_MAX ? cleaned : `${cleaned.slice(0, ERROR_SNIPPET_MAX - 1)}…`;
}

function healStageOf(state: string | null): HealStage {
  if (!state || HEAL_CLOSED_STATES.includes(state)) return "closed";
  if (HEAL_BLOCKED_STATES.includes(state)) return "blocked";
  if (HEAL_CLASSIFIED_STATES.includes(state)) return "classified";
  // planned / attempting / repairing / verifying / verified / landed / observing
  return "attempting";
}

function attemptOutcomeOf(record: HealAttemptRecord): string | null {
  const explicit = record.outcome ?? record.result ?? record.state ?? null;
  if (explicit) return explicit;
  if (typeof record.verification?.ok === "boolean") {
    return record.verification.ok ? "verified" : "verify failed";
  }
  if (typeof record.ok === "boolean") {
    return record.ok ? "ok" : record.reason || "failed";
  }
  return null;
}

function normalizeAttempts(item: HealItemRecord): {
  attempts: number;
  lastAttempt: string | null;
  attemptHistory: HealAttemptDetail[];
} {
  if (!Array.isArray(item.attempts)) {
    return {
      attempts: typeof item.attempts === "number" && Number.isFinite(item.attempts) ? item.attempts : 0,
      lastAttempt: null,
      attemptHistory: [],
    };
  }

  const attemptHistory: HealAttemptDetail[] = item.attempts
    .filter((rec): rec is HealAttemptRecord => Boolean(rec && typeof rec === "object"))
    .map((rec) => {
      const startedAt = toIso(rec.started_at ?? rec.startedAt);
      const finishedAt = toIso(rec.finished_at ?? rec.finishedAt);
      const at = finishedAt ?? startedAt ?? toIso(rec.at);
      const durationMs =
        typeof rec.duration_ms === "number" && Number.isFinite(rec.duration_ms)
          ? rec.duration_ms
          : typeof rec.durationMs === "number" && Number.isFinite(rec.durationMs)
            ? rec.durationMs
            : null;
      const summary =
        typeof rec.summary === "string" && rec.summary.trim()
          ? rec.summary.trim()
          : typeof rec.reason === "string" && rec.reason.trim()
            ? rec.reason.trim()
            : typeof rec.exit_code === "number"
              ? `exit ${rec.exit_code}`
              : null;
      return {
        id: typeof rec.id === "string" && rec.id.trim() ? rec.id.trim() : null,
        action: typeof rec.action === "string" && rec.action.trim() ? rec.action.trim() : null,
        playbook: typeof rec.playbook === "string" && rec.playbook.trim() ? rec.playbook.trim() : null,
        outcome: attemptOutcomeOf(rec),
        summary,
        ok: typeof rec.ok === "boolean" ? rec.ok : null,
        verified: typeof rec.verification?.ok === "boolean" ? rec.verification.ok : null,
        at,
        startedAt,
        finishedAt,
        durationMs,
      };
    });

  const last = attemptHistory[attemptHistory.length - 1];
  return {
    attempts: item.attempts.length,
    lastAttempt: last?.outcome ?? null,
    attemptHistory,
  };
}

/* ------------------------------------------------------------------ */
/* Source freshness reader (mirrors scripts/qa/heal-sources.js)        */
/* ------------------------------------------------------------------ */

interface ArtifactInspection {
  exists: boolean;
  valid: boolean;
  error: string | null;
  updatedAt: string | null;
}

function inspectJsonSource(
  filePath: string,
  realQaRuns: string,
  extractAt: (doc: Record<string, unknown>) => string | null,
  validate?: (doc: Record<string, unknown>) => string | null,
): ArtifactInspection {
  if (!fs.existsSync(filePath)) {
    return { exists: false, valid: false, error: "missing", updatedAt: null };
  }
  const realFile = safeRealpath(filePath);
  if (!realFile || !isContained(realQaRuns, realFile)) {
    return { exists: false, valid: false, error: "outside qa-runs", updatedAt: null };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(realFile, "utf8"));
  } catch (error) {
    return {
      exists: true,
      valid: false,
      error: `invalid JSON: ${(error as Error).message}`,
      updatedAt: null,
    };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { exists: true, valid: false, error: "artifact must be a JSON object", updatedAt: null };
  }
  const doc = parsed as Record<string, unknown>;
  const updatedAt = extractAt(doc);
  if (!updatedAt) {
    return { exists: true, valid: false, error: "missing or invalid timestamp", updatedAt: null };
  }
  if (validate) {
    const err = validate(doc);
    if (err) return { exists: true, valid: false, error: err, updatedAt: null };
  }
  return { exists: true, valid: true, error: null, updatedAt };
}

function inspectGateLedgerSource(filePath: string, realQaRuns: string): ArtifactInspection {
  if (!fs.existsSync(filePath)) {
    return { exists: false, valid: false, error: "missing", updatedAt: null };
  }
  const realFile = safeRealpath(filePath);
  if (!realFile || !isContained(realQaRuns, realFile)) {
    return { exists: false, valid: false, error: "outside qa-runs", updatedAt: null };
  }
  let raw: string;
  try {
    raw = fs.readFileSync(realFile, "utf8");
  } catch (error) {
    return { exists: true, valid: false, error: (error as Error).message, updatedAt: null };
  }
  let newestMs: number | null = null;
  let validEvents = 0;
  let corrupt = 0;
  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const event = JSON.parse(line) as Record<string, unknown>;
      validEvents += 1;
      if (!event || !event.phase || !event.result) continue;
      const ms = Date.parse(String(event.at ?? event.generated_at ?? ""));
      if (Number.isFinite(ms) && (newestMs === null || ms > newestMs)) newestMs = ms;
    } catch {
      corrupt += 1;
    }
  }
  if (validEvents === 0) {
    return {
      exists: true,
      valid: false,
      error: corrupt > 0 ? `all ${corrupt} ledger line(s) corrupt` : "empty ledger",
      updatedAt: null,
    };
  }
  if (newestMs === null) {
    return { exists: true, valid: false, error: "no valid gate events with timestamp", updatedAt: null };
  }
  return { exists: true, valid: true, error: null, updatedAt: new Date(newestMs).toISOString() };
}

function lastSignalAtFor(state: HealState | null, source: HealSourceKey): string | null {
  let newestMs: number | null = null;
  for (const item of state?.items ?? []) {
    if (!item) continue;
    const match =
      source === "drift"
        ? item.source === "drift" || item.kind === "drift"
        : item.source === source && (source !== "doctor" || item.kind !== "drift");
    if (!match) continue;
    const ms = Date.parse(item.last_seen ?? item.first_seen ?? "");
    if (Number.isFinite(ms) && (newestMs === null || ms > newestMs)) newestMs = ms;
  }
  return newestMs !== null ? new Date(newestMs).toISOString() : null;
}

/**
 * Evaluate freshness for all 6 implemented heal sources (`nightly`, `gate`,
 * `doctor`, `drift`, `ci`, `uat`). Never fabricates an observation.
 */
export function readHealSourcesFreshness(
  root: string,
  healPolicy: HealPolicyConfig | null,
  state: HealState | null,
  now: number,
): HealSourceFreshness[] {
  const realRoot = safeRealpath(root);
  const qaRunsDir = realRoot ? path.join(realRoot, ".agents", "qa-runs") : null;
  const realQaRuns = qaRunsDir ? safeRealpath(qaRunsDir) : null;
  const qaRunsSafe = realRoot && realQaRuns && isContained(realRoot, realQaRuns) ? realQaRuns : null;

  const configuredList = Array.isArray(healPolicy?.sources) ? new Set(healPolicy.sources) : null;
  const freshnessOverrides = healPolicy?.source_freshness_sec ?? {};

  return HEAL_SOURCES.map((source) => {
    const meta = SOURCE_META[source];
    const override = freshnessOverrides[source];
    const maxAgeSec =
      typeof override === "number" && Number.isFinite(override) && override > 0
        ? override
        : meta.defaultMaxAgeSec;
    const lastSignalAt = lastSignalAtFor(state, source);

    if (configuredList && !configuredList.has(source)) {
      return {
        source,
        status: "unconfigured",
        artifact: meta.artifact,
        artifactExists: false,
        updatedAt: null,
        lastSignalAt,
        ageMs: null,
        maxAgeSec,
        error: null,
      };
    }

    if (!qaRunsSafe) {
      return {
        source,
        status: "missing",
        artifact: meta.artifact,
        artifactExists: false,
        updatedAt: null,
        lastSignalAt,
        ageMs: null,
        maxAgeSec,
        error: "missing",
      };
    }

    let info: ArtifactInspection;
    if (source === "nightly") {
      info = inspectJsonSource(path.join(qaRunsSafe, "nightly", "latest.json"), qaRunsSafe, (doc) =>
        firstParseableIso([doc.finishedAt, doc.startedAt, doc.generated_at, doc.at, doc.stamp]),
      );
    } else if (source === "gate") {
      info = inspectGateLedgerSource(path.join(qaRunsSafe, "gates", "ledger.jsonl"), qaRunsSafe);
    } else if (source === "doctor" || source === "drift") {
      info = inspectJsonSource(
        path.join(qaRunsSafe, "doctor", "latest.json"),
        qaRunsSafe,
        (doc) => firstParseableIso([doc.at, doc.generated_at]),
        (doc) =>
          typeof doc.ok === "boolean" || typeof doc.drift === "number"
            ? null
            : "missing boolean ok or numeric drift",
      );
    } else if (source === "ci") {
      info = inspectJsonSource(
        path.join(qaRunsSafe, "ci", "latest.json"),
        qaRunsSafe,
        (doc) => firstParseableIso([doc.at, doc.generated_at]),
        (doc) => (Array.isArray(doc.runs) ? null : "missing runs array"),
      );
    } else {
      info = inspectJsonSource(
        path.join(qaRunsSafe, "uat", "latest.json"),
        qaRunsSafe,
        (doc) => firstParseableIso([doc.at, doc.generated_at]),
        (doc) => (typeof doc.ok === "boolean" ? null : "missing boolean ok"),
      );
    }

    const atMs = info.updatedAt ? Date.parse(info.updatedAt) : Number.NaN;
    let status: HealSourceStatus;
    let error = info.error;
    let ageMs: number | null = null;

    if (!info.exists) {
      status = "missing";
    } else if (!info.valid) {
      status = "invalid";
    } else if (Number.isFinite(atMs) && atMs > now + FUTURE_SKEW_MS) {
      status = "invalid";
      error = error ?? "future-dated artifact";
    } else if (!Number.isFinite(atMs)) {
      status = "missing";
    } else {
      ageMs = Math.max(0, now - atMs);
      status = ageMs / 1000 > maxAgeSec ? "stale" : "fresh";
    }

    return {
      source,
      status,
      artifact: meta.artifact,
      artifactExists: info.exists,
      updatedAt: info.updatedAt,
      lastSignalAt,
      ageMs,
      maxAgeSec,
      error,
    };
  });
}

/* ------------------------------------------------------------------ */
/* Scorecard reader (.agents/qa-runs/heal/latest.json -> report.json)  */
/* ------------------------------------------------------------------ */

function finiteNum(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/**
 * Parse the report referenced by `.agents/qa-runs/heal/latest.json`. Verifies
 * `realpathSync` containment inside `.agents/qa-runs/heal/` so a tampered
 * `report` pointer can never escape the heal runs directory.
 */
export function readHealScorecard(root: string, latest: HealLatest | null): HealScorecard | null {
  if (!latest || typeof latest.report !== "string" || !latest.report.trim()) return null;

  const realRoot = safeRealpath(root);
  if (!realRoot) return null;
  const realHealDir = safeRealpath(path.join(realRoot, ".agents", "qa-runs", "heal"));
  if (!realHealDir || !isContained(realRoot, realHealDir)) return null;

  const candidate = path.resolve(realHealDir, latest.report.trim());
  const realReport = safeRealpath(candidate);
  if (!realReport || !isContained(realHealDir, realReport)) return null;

  let parsed: unknown;
  try {
    if (!fs.statSync(realReport).isFile()) return null;
    parsed = JSON.parse(fs.readFileSync(realReport, "utf8"));
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const doc = parsed as Record<string, unknown>;

  const rawRows = Array.isArray(doc.rows) ? doc.rows : [];
  const rows: HealScorecardRow[] = [];
  for (const entry of rawRows) {
    if (!entry || typeof entry !== "object") continue;
    const rec = entry as Record<string, unknown>;
    const id = typeof rec.id === "string" && rec.id.trim() ? rec.id.trim() : null;
    const label = typeof rec.label === "string" && rec.label.trim() ? rec.label.trim() : id;
    if (!id || !label) continue;
    rows.push({
      id,
      label,
      value: finiteNum(rec.value),
      baseline: finiteNum(rec.baseline),
      delta: finiteNum(rec.delta),
      target: finiteNum(rec.target),
      unit: typeof rec.unit === "string" && rec.unit.trim() ? rec.unit.trim() : "count",
      direction: rec.direction === "down" ? "down" : "up",
      source: typeof rec.source === "string" && rec.source.trim() ? rec.source.trim() : "heal",
    });
  }

  let topDriver: HealTopDriver | null = null;
  if (doc.top_driver && typeof doc.top_driver === "object" && !Array.isArray(doc.top_driver)) {
    const td = doc.top_driver as Record<string, unknown>;
    if (typeof td.id === "string" && typeof td.label === "string") {
      topDriver = {
        id: td.id,
        label: td.label,
        value: finiteNum(td.value),
        target: finiteNum(td.target),
        burn: finiteNum(td.burn),
        infinite: td.infinite === true,
      };
    }
  }

  const observedCount = rows.filter((row) => row.value !== null).length;
  return {
    generatedAt: toIso(doc.generated_at ?? latest.generated_at),
    hhi: finiteNum(doc.hhi) ?? finiteNum(latest.hhi),
    trend: finiteNum(doc.trend),
    windowDays: finiteNum(doc.window_days),
    sampleCount: finiteNum(doc.sample_count),
    safetyViolation: doc.safety_violation === true,
    topDriver,
    observedCount,
    totalCount: rows.length,
    rows,
  };
}

/* ------------------------------------------------------------------ */
/* View-model builder                                                  */
/* ------------------------------------------------------------------ */

function devStatusIndexFrom(
  factory: FactoryView | null | undefined,
  explicit: Map<string, HealDevStatus> | Record<string, HealDevStatus> | undefined,
  journaled: Set<string>,
): Map<string, HealDevStatus> {
  const index = new Map<string, HealDevStatus>();
  if (factory) {
    for (const station of factory.stations) {
      for (const item of station.items) {
        const key = item.feature.toUpperCase();
        // Intake board rows not yet taken into the orchestrator are NOT active in Dev Loop.
        if (station.key === "intake" && !item.jobId && !journaled.has(key)) continue;
        index.set(key, {
          station: station.key,
          stationLabel: station.label,
          phase: item.phase,
          state: item.state,
          feature: item.feature,
          running: item.running,
          worker: item.worker,
          elapsedMs: item.elapsedMs,
        });
      }
    }
  }
  if (explicit instanceof Map) {
    for (const [k, v] of explicit.entries()) index.set(k.toUpperCase(), v);
  } else if (explicit && typeof explicit === "object") {
    for (const [k, v] of Object.entries(explicit)) index.set(k.toUpperCase(), v);
  }
  return index;
}

function timeValue(iso: string | null): number {
  const ms = iso ? Date.parse(iso) : Number.NaN;
  return Number.isFinite(ms) ? ms : 0;
}

/** Project heal state into the Heal workspace view-model. Board rows link a fix
 *  item to its dev-loop handoff row by heal id / signature in task+evidence;
 *  journaled features carry live `devStatus` and are never marked `readyForDev`
 *  twice. Never invents: missing state/latest is `available: false`. */
export function buildHealView(input: HealViewInput): HealView {
  const { state, latest, policy, healPolicy } = input;
  const rows = Array.isArray(input.rows) ? input.rows : [];
  const journaled = new Set<string>(
    [...(input.journaled ?? [])].map((id) => String(id).toUpperCase()),
  );
  const devStatusMap = devStatusIndexFrom(input.factory, input.devStatusByFeature, journaled);
  for (const key of devStatusMap.keys()) journaled.add(key);

  const breakerOpen = Boolean(state?.breaker_until && Date.parse(state.breaker_until) > input.now);
  const killSwitch = Boolean(policy?.kill_switch || healPolicy?.kill_switch);
  const breakerUntil = breakerOpen ? (state?.breaker_until ?? null) : null;
  const redMain = Boolean(state?.red_main);
  const errorBudgetFrozen = Boolean(state?.error_budget_frozen);
  const consecutiveFailures = state?.consecutive_failures ?? 0;

  const items: HealItemView[] = (state?.items ?? [])
    .filter((item) => item && (item.id || item.title))
    .map((item) => {
      const id = item.id ?? "heal-item";
      const sig8 = item.sig8 ?? (item.signature ? item.signature.slice(0, 8) : null);
      const explicitRowId =
        typeof item.board_row === "string" && item.board_row.trim()
          ? item.board_row.trim().toUpperCase()
          : null;
      const match =
        (explicitRowId ? rows.find((row) => row.id.toUpperCase() === explicitRowId) : undefined) ??
        rows.find((row) => rowReferencesHeal(row, id, sig8));
      const boardFeature = match?.id ?? null;
      const boardRow = boardFeature ?? explicitRowId;
      const devStatus = boardRow ? (devStatusMap.get(boardRow.toUpperCase()) ?? null) : null;
      const stage = healStageOf(item.state ?? null);
      const { attempts, lastAttempt, attemptHistory } = normalizeAttempts(item);
      const isProduct = (item.class ?? "").toLowerCase() === "product";
      const firstEvidence = Array.isArray(item.evidence)
        ? item.evidence.find((e) => e && typeof e === "object")
        : undefined;
      const evidencePointer =
        typeof item.evidence_pointer === "string" && item.evidence_pointer.trim()
          ? item.evidence_pointer.trim()
          : typeof firstEvidence?.pointer === "string" && firstEvidence.pointer.trim()
            ? firstEvidence.pointer.trim()
            : null;
      const errorLine = typeof item.error_line === "string" ? item.error_line : null;
      const errorSnippet = truncateSnippet(
        errorLine ?? (typeof firstEvidence?.text === "string" ? firstEvidence.text : null),
      );

      return {
        id,
        signature: typeof item.signature === "string" && item.signature.trim() ? item.signature.trim() : null,
        source: item.source ?? null,
        kind: item.kind ?? null,
        title: item.title ?? item.error_line ?? id,
        state: item.state ?? null,
        stage,
        severity: item.severity ?? null,
        class: item.class ?? null,
        risk: item.risk ?? null,
        riskReason: typeof item.risk_reason === "string" && item.risk_reason.trim() ? item.risk_reason.trim() : null,
        tier: typeof item.tier === "string" && item.tier.trim() ? item.tier.trim() : null,
        playbook: item.playbook ?? null,
        test: item.test ?? null,
        repro: typeof item.repro === "string" && item.repro.trim() ? item.repro : null,
        errorLine,
        errorSnippet,
        evidencePointer,
        occurrences: typeof item.occurrences === "number" ? item.occurrences : null,
        firstSeen: toIso(item.first_seen) ?? item.first_seen ?? null,
        lastSeen: toIso(item.last_seen) ?? item.last_seen ?? null,
        attempts,
        attemptHistory,
        lastAttempt,
        boardFeature,
        boardRow,
        devStatus,
        readyForDev: Boolean(
          isProduct && stage === "classified" && boardFeature && !journaled.has(boardFeature.toUpperCase()),
        ),
        awaitingBoardRow: Boolean(isProduct && stage === "classified" && !boardFeature),
      };
    })
    .sort((a, b) => {
      // Actionable first: ready → blocked → attempting → classified → closed,
      // then most recently seen. Closed items trail so the workspace leads with work.
      const rank = (v: HealItemView) =>
        v.readyForDev
          ? 0
          : v.stage === "blocked"
            ? 1
            : v.stage === "attempting"
              ? 2
              : v.stage === "classified"
                ? 3
                : 4;
      const byRank = rank(a) - rank(b);
      if (byRank !== 0) return byRank;
      return timeValue(b.lastSeen) - timeValue(a.lastSeen);
    });

  const handoffQueue = items
    .filter((item) => item.readyForDev || (item.stage !== "closed" && item.devStatus !== null) || item.awaitingBoardRow)
    .sort((a, b) => {
      const rank = (v: HealItemView) => (v.readyForDev ? 0 : v.devStatus !== null ? 1 : 2);
      const byRank = rank(a) - rank(b);
      if (byRank !== 0) return byRank;
      return timeValue(b.lastSeen) - timeValue(a.lastSeen);
    });

  const guards: HealGuards = {
    killSwitch,
    redMain,
    errorBudgetFrozen,
    consecutiveFailures,
    breakerUntil,
  };

  return {
    available: Boolean(state || latest),
    mode: normalizeMode(healPolicy?.mode),
    lastRunAt: toIso(latest?.generated_at) ?? latest?.generated_at ?? null,
    openCount: items.filter((item) => item.stage !== "closed").length,
    blockedCount: items.filter((item) => item.stage === "blocked").length,
    classifiedCount: items.filter((item) => item.stage === "classified").length,
    closedCount: items.filter((item) => item.stage === "closed").length,
    readyCount: items.filter((item) => item.readyForDev).length,
    killSwitch,
    breakerUntil,
    redMain,
    errorBudgetFrozen,
    consecutiveFailures,
    guards,
    sources: input.sources ?? [],
    scorecard: input.scorecard ?? null,
    handoffQueue,
    items,
  };
}

export function emptyHealView(): HealView {
  return {
    available: false,
    mode: "unknown",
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
    guards: {
      killSwitch: false,
      redMain: false,
      errorBudgetFrozen: false,
      consecutiveFailures: 0,
      breakerUntil: null,
    },
    sources: [],
    scorecard: null,
    handoffQueue: [],
    items: [],
  };
}
