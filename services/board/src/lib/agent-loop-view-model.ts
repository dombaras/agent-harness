/**
 * Pure Dev-loop control-room view-model (F-175 Slice 1).
 *
 * Derives the three presentation facts the redesigned Dev surface needs from
 * the factory snapshot: a run's position on the 5-stage track, the bounded
 * "needs you" inbox, and the next queue pick. No React and no strings here, so
 * the rules stay deterministic and unit-testable; components map the typed
 * results onto `strings.ts`.
 */

import { factoryOriginOf } from "./agent-loop-origin";
import type {
  FactoryAttention,
  FactoryAttentionKind,
  FactoryIntake,
  FactoryItem,
  FactoryOrigin,
  FactoryStation,
} from "./agent-loop-factory";

/** The run track ignores Intake: a taken row always starts at Plan. */
export const LOOP_STAGES = ["design", "implement", "verify", "land", "deploy"] as const;
export type LoopStageKey = (typeof LOOP_STAGES)[number];
export type LoopStageState = "done" | "current" | "pending";

export interface LoopStageSegment {
  key: LoopStageKey;
  state: LoopStageState;
}

const PHASE_TO_STAGE: Record<string, LoopStageKey> = {
  prep: "design",
  design: "design",
  implement: "implement",
  verify: "verify",
  land: "land",
  deploy: "deploy",
};

/**
 * Index into `LOOP_STAGES` for the item's current position, or null when the
 * snapshot does not carry a recognisable stage (intake/unknown). A null index
 * renders an all-pending track rather than inventing progress.
 */
export function stageIndex(item: Pick<FactoryItem, "phase" | "state">): number | null {
  const state = String(item.state ?? "");
  if (state === "landing") return LOOP_STAGES.indexOf("land");
  if (state === "landed" || state === "deployed") return LOOP_STAGES.indexOf("deploy");
  const stage = PHASE_TO_STAGE[String(item.phase ?? "")];
  return stage ? LOOP_STAGES.indexOf(stage) : null;
}

/**
 * The one run the header may name as "Running". Only an item whose `running`
 * flag is set qualifies; an idle list (or one holding only failures) yields
 * null, so stale work is never presented as live execution (F-176).
 */
export function pickRunningItem(items: FactoryItem[]): FactoryItem | null {
  return items.find((item) => item.running) ?? null;
}

export function buildStageTrack(
  item: Pick<FactoryItem, "phase" | "state">,
): LoopStageSegment[] {
  const current = stageIndex(item);
  return LOOP_STAGES.map((key, index) => ({
    key,
    state:
      current === null ? "pending" : index < current ? "done" : index === current ? "current" : "pending",
  }));
}

/* ---- Run row condition ------------------------------------------------- */

/** What a run row must say about its own state (F-178). */
export type RunCondition = "stalled" | "failed" | "queued" | "reason" | "running";

/**
 * One condition per run row, most urgent first: a stalled worker, a terminal
 * failure, a queued job with no worker, then any recorded reason. Pure so the
 * row's status line and its action buttons share one decision.
 */
export function runCondition(
  item: Pick<FactoryItem, "stalled" | "state" | "startable" | "reason">,
): RunCondition {
  if (item.stalled) return "stalled";
  if (item.state === "failed" || item.state === "quarantined") return "failed";
  if (item.startable) return "queued";
  return item.reason ? "reason" : "running";
}

/* ---- Needs-you inbox --------------------------------------------------- */

export interface NeedsYouRow {
  kind: FactoryAttentionKind;
  feature: string | null;
  reason: string;
}

export interface NeedsYouView {
  rows: NeedsYouRow[];
  /** How many actionable rows sit beyond the visible cap. */
  hiddenCount: number;
}

/** Human decisions come first; the list is capped so it never becomes a wall. */
const NEEDS_YOU_ORDER: Record<FactoryAttentionKind, number> = {
  approval_required: 0,
  failed: 1,
  paused: 2,
  quarantined: 3,
  lander_stale: 4,
};

export function deriveNeedsYou(attention: FactoryAttention[], limit = 3): NeedsYouView {
  const actionable = attention
    .filter((entry) => entry.kind in NEEDS_YOU_ORDER)
    .map((entry, index) => ({ entry, index }))
    .sort(
      (a, b) =>
        NEEDS_YOU_ORDER[a.entry.kind] - NEEDS_YOU_ORDER[b.entry.kind] || a.index - b.index,
    )
    .map(({ entry }) => entry);

  const cap = Math.max(0, Math.floor(limit));
  const rows = actionable.slice(0, cap);
  return {
    rows: rows.map((entry) => ({ kind: entry.kind, feature: entry.feature, reason: entry.reason })),
    hiddenCount: actionable.length - rows.length,
  };
}

/* ---- Queue ------------------------------------------------------------- */

export interface IntakeEntry {
  id: string;
  task: string;
  priority: string | null;
  kind: string;
  epic: string | null;
  origin: FactoryOrigin;
  healId: string | null;
  /** True for board rows an operator can still take into the factory. */
  canTake: boolean;
  /** True for a journaled Intake-station item (not a raw board row). */
  journaled: boolean;
  running: boolean;
  elapsedMs: number | null;
}

/**
 * One normalised Intake list: eligible board rows first, then any journaled
 * Intake items not already represented by a row (the factory builder emits both
 * views of the same row, so dedupe by id).
 */
export function buildIntakeEntries(
  intake: FactoryIntake,
  station?: FactoryStation,
): IntakeEntry[] {
  const seen = new Set<string>();
  const entries: IntakeEntry[] = [];
  for (const row of intake.rows) {
    seen.add(row.id);
    const provenance = factoryOriginOf(row);
    entries.push({
      id: row.id,
      task: row.task,
      priority: row.priority || null,
      kind: row.kind,
      epic: row.epic || null,
      origin: provenance.origin,
      healId: provenance.healId,
      canTake: true,
      journaled: false,
      running: false,
      elapsedMs: null,
    });
  }
  for (const item of station?.items ?? []) {
    if (seen.has(item.feature)) continue;
    seen.add(item.feature);
    entries.push({
      id: item.feature,
      task: item.task ?? item.reason ?? "",
      priority: item.priority ?? item.boardPriority ?? null,
      kind: item.state,
      epic: null,
      origin: item.origin,
      healId: item.healId ?? null,
      canTake: false,
      journaled: true,
      running: item.running,
      elapsedMs: item.elapsedMs,
    });
  }
  return entries;
}

export interface NextUp {
  id: string;
  task: string;
  priority: string | null;
  origin: FactoryOrigin;
  elapsedMs: number | null;
}

/**
 * First eligible queue row. The factory already orders rows queued → open →
 * in-progress, so the head of that list is the next pick; a journaled Intake
 * item is only used when there is no board row left.
 */
export function selectNextUp(
  intake: FactoryIntake,
  station?: FactoryStation,
): NextUp | null {
  const entries = buildIntakeEntries(intake, station);
  const row = entries.find((entry) => entry.canTake);
  const fallback = entries.find((entry) => !entry.canTake);
  const pick = row ?? fallback;
  if (!pick) return null;
  return {
    id: pick.id,
    task: pick.task,
    priority: pick.priority,
    origin: pick.origin,
    elapsedMs: pick.elapsedMs,
  };
}
