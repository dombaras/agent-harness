/* Console labels & semantic helpers for the agent-loop workspaces (F-138, F-173).
 *
 * Every user-facing string comes from `strings.ts`; this module maps typed
 * snapshot unions onto those strings and semantic CSS tones so JSX stays clean.
 */

import type { BadgeVariant } from "@/components/console/primitives";
import { S } from "@/components/console/strings";
import type {
  AgentLaneKey,
  AgentRunner,
  ControlState,
  HealPolicyMode,
  HealSourceKey,
  HealSourceStatus,
  HealStage,
  LaneResult,
  LaneStatus,
} from "@/lib/agent-loop";
import type { FactoryAttentionKind, FactoryBoardRow, FactoryStationKey } from "@/lib/agent-loop-factory";
import { factoryOriginOf, type FactoryOrigin } from "@/lib/agent-loop-origin";

export type ControlKey = ControlState["key"];
export type SemanticTone = "ok" | "amber" | "danger" | "info" | "neutral";

export const LANE_ICONS: Record<AgentLaneKey, string> = {
  "run-loop": "activity",
  heal: "wrench",
  feedback: "shield",
  nightly: "clock",
  orchestrator: "list",
};

const LANE_LABELS: Record<string, string> = {
  "run-loop": S.agentLoop.laneLabels.runLoop,
  heal: S.agentLoop.laneLabels.heal,
  feedback: S.agentLoop.laneLabels.feedback,
  nightly: S.agentLoop.laneLabels.nightly,
  orchestrator: S.agentLoop.laneLabels.orchestrator,
};

const STATUS_LABELS: Record<string, string> = {
  running: S.agentLoop.status.running,
  paused: S.agentLoop.status.paused,
  idle: S.agentLoop.status.idle,
  unknown: S.agentLoop.status.unknown,
};

const RESULT_LABELS: Record<string, string> = {
  pass: S.agentLoop.result.pass,
  fail: S.agentLoop.result.fail,
  unknown: S.agentLoop.result.unknown,
};

const FACTORY_STATION_LABELS: Record<FactoryStationKey, string> = {
  intake: S.agentLoop.factory.stationLabels.intake,
  design: S.agentLoop.factory.stationLabels.design,
  implement: S.agentLoop.factory.stationLabels.implement,
  verify: S.agentLoop.factory.stationLabels.verify,
  land: S.agentLoop.factory.stationLabels.land,
  deploy: S.agentLoop.factory.stationLabels.deploy,
};

const FACTORY_PHASE_LABELS: Record<string, string> = {
  intake: S.agentLoop.factory.phaseLabels.intake,
  prep: S.agentLoop.factory.phaseLabels.prep,
  design: S.agentLoop.factory.phaseLabels.design,
  implement: S.agentLoop.factory.phaseLabels.implement,
  verify: S.agentLoop.factory.phaseLabels.verify,
  land: S.agentLoop.factory.phaseLabels.land,
  deploy: S.agentLoop.factory.phaseLabels.deploy,
  unknown: S.agentLoop.factory.phaseLabels.unknown,
};

const FACTORY_ATTENTION_LABELS: Record<FactoryAttentionKind, string> = {
  approval_required: S.agentLoop.factory.attentionKinds.approvalRequired,
  paused: S.agentLoop.factory.attentionKinds.paused,
  failed: S.agentLoop.factory.attentionKinds.failed,
  quarantined: S.agentLoop.factory.attentionKinds.quarantined,
  lander_stale: S.agentLoop.factory.attentionKinds.landerStale,
};

const RUNNER_LABELS: Record<AgentRunner["status"], string> = S.agentLoop.autonomy.runnerLabels;
const INTAKE_KIND_LABELS: Record<string, string> = S.agentLoop.intake.kindLabels;
const ORIGIN_LABELS: Record<FactoryOrigin, string> = {
  board: S.agentLoop.origin.board,
  heal: S.agentLoop.origin.heal,
  feedback: S.agentLoop.origin.feedback,
};
const HEAL_STAGE_LABELS: Record<HealStage, string> = {
  classified: S.agentLoop.heal.stageLabels.classified,
  attempting: S.agentLoop.heal.stageLabels.attempting,
  blocked: S.agentLoop.heal.stageLabels.blocked,
  closed: S.agentLoop.heal.stageLabels.closed,
};
const HEAL_STATE_LABELS: Record<string, string> = S.agentLoop.heal.stateLabels;
const HEAL_MODE_LABELS: Record<HealPolicyMode, string> = S.agentLoop.heal.modes;
const HEAL_SOURCE_LABELS: Record<HealSourceKey, string> = S.agentLoop.heal.sourceLabels;
const HEAL_SOURCE_STATUS_LABELS: Record<HealSourceStatus, string> = S.agentLoop.heal.sourceStatuses;

export function laneLabel(lane: AgentLaneKey): string {
  return LANE_LABELS[lane] ?? S.agentLoop.laneLabels.orchestrator;
}

export function statusLabel(status: LaneStatus): string {
  return STATUS_LABELS[status] ?? S.agentLoop.status.unknown;
}

export function resultLabel(result: LaneResult): string {
  return RESULT_LABELS[result] ?? S.agentLoop.result.unknown;
}

export function resultVariant(result: LaneResult): BadgeVariant {
  return result === "fail" ? "destructive" : result === "pass" ? "default" : "secondary";
}

export function factoryStationLabel(key: FactoryStationKey): string {
  return FACTORY_STATION_LABELS[key] ?? S.agentLoop.factory.stationLabels.intake;
}

export function factoryPhaseLabel(phase: string): string {
  return FACTORY_PHASE_LABELS[phase] ?? phase;
}

export function factoryAttentionLabel(kind: FactoryAttentionKind): string {
  return FACTORY_ATTENTION_LABELS[kind] ?? S.agentLoop.factory.attentionKinds.failed;
}

export function runnerLabel(status: AgentRunner["status"]): string {
  return RUNNER_LABELS[status] ?? S.agentLoop.status.unknown;
}

export function intakeKindLabel(kind: string): string {
  return INTAKE_KIND_LABELS[kind] ?? kind;
}

export function originLabel(origin: FactoryOrigin): string {
  return ORIGIN_LABELS[origin] ?? S.agentLoop.origin.board;
}

/** Delegates to the shared pure helper (`agent-loop-origin.ts`) so Intake
 *  badges match server-side station origin/healId parsing verbatim. */
export function rowOrigin(row: Pick<FactoryBoardRow, "task" | "evidence">): {
  origin: FactoryOrigin;
  healId: string | null;
} {
  return factoryOriginOf(row);
}

export function healStageLabel(stage: HealStage): string {
  return HEAL_STAGE_LABELS[stage] ?? stage;
}

/** Distinct raw heal state label when it carries nuance beyond the stage column. */
export function healStateLabel(state: string | null): string | null {
  if (!state) return null;
  return HEAL_STATE_LABELS[state] ?? null;
}

export function healModeLabel(mode: HealPolicyMode | undefined): string {
  if (!mode) return HEAL_MODE_LABELS.unknown;
  return HEAL_MODE_LABELS[mode] ?? HEAL_MODE_LABELS.unknown;
}

export function healModeTone(mode: HealPolicyMode | undefined): SemanticTone {
  if (mode === "auto") return "ok";
  if (mode === "assist") return "info";
  if (mode === "observe") return "amber";
  if (mode === "off") return "danger";
  return "neutral";
}

export function healSourceLabel(source: HealSourceKey): string {
  return HEAL_SOURCE_LABELS[source] ?? source;
}

export function healSourceStatusLabel(status: HealSourceStatus): string {
  return HEAL_SOURCE_STATUS_LABELS[status] ?? status;
}

export function healSourceTone(status: HealSourceStatus): SemanticTone {
  if (status === "fresh") return "ok";
  if (status === "stale") return "amber";
  if (status === "invalid") return "danger";
  return "neutral";
}

export function severityTone(severity: string | null): SemanticTone {
  if (!severity) return "neutral";
  if (/critical|high|sev1|p1/i.test(severity)) return "danger";
  if (/medium|med|warn|p2/i.test(severity)) return "amber";
  return "neutral";
}

export function riskTone(risk: string | null): SemanticTone {
  if (!risk) return "neutral";
  if (/high|critical/i.test(risk)) return "danger";
  if (/med/i.test(risk)) return "amber";
  return "ok";
}

export function priorityClass(priority: string | null | undefined): string {
  if (!priority) return "";
  const upper = priority.trim().toUpperCase();
  if (upper === "P1" || upper === "P2" || upper === "P3" || upper === "P4") {
    return `c-badge--toned-${upper}`;
  }
  return "";
}

export function formatRelativeAge(ageMs: number | null): string {
  if (ageMs === null || !Number.isFinite(ageMs) || ageMs < 0) return S.agentLoop.never;
  const sec = Math.floor(ageMs / 1000);
  if (sec < 60) return `${sec}s ago`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ago`;
  const hrs = Math.floor(min / 60);
  if (hrs < 48) return `${hrs}h ago`;
  return `${Math.floor(hrs / 24)}d ago`;
}

export function controlLabel(key: ControlKey): string {
  switch (key) {
    case "orchestrator-run":
      return S.agentLoop.controls.run;
    case "orchestrator-pause":
      return S.agentLoop.controls.pause;
    case "orchestrator-resume":
      return S.agentLoop.controls.resume;
    case "service-restart":
      return S.agentLoop.controls.restart;
    case "feedback-kill":
      return S.agentLoop.controls.kill;
    default:
      return S.agentLoop.controls.unkill;
  }
}

export function controlIcon(key: ControlKey): string {
  if (key === "orchestrator-run") return "play";
  if (key === "service-restart") return "server";
  return key === "orchestrator-pause" ? "pause" : key === "orchestrator-resume" ? "play" : "shield";
}
