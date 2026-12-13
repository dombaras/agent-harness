"use client";

/* Dev-side panes of the shared WorkItemDrawer (F-175 Slice 2).
 *
 * Overview answers "where is it / why is it waiting", History lists phase
 * transitions, Workspace carries git and ownership metadata. Docs (rendered
 * FeatureArtifactsTab) and Logs (RunnerLogView) are mounted by the drawer
 * shell itself so they only fetch while their tab is open.
 */

import type { ReactNode } from "react";
import { Badge, Button, Icon } from "@/components/console/primitives";
import { S } from "@/components/console/strings";
import type { ArtifactKey } from "@/lib/agent-loop-artifacts";
import type { FactoryAttention, FactoryBoardRow, FactoryItem, FactoryStationKey } from "@/lib/agent-loop-factory";
import { formatDateTime, formatElapsed } from "@/lib/console-format";
import { actionKey } from "./actions";
import { factoryPhaseLabel, factoryStationLabel, priorityClass, riskTone, rowOrigin } from "./labels";
import { OriginBadge } from "./OriginBadge";
import type { FeatureActions } from "./types";

const STATION_ORDER: readonly FactoryStationKey[] = [
  "intake",
  "design",
  "implement",
  "verify",
  "land",
  "deploy",
];

const CHECKLIST_KEYS: ReadonlyArray<{ key: ArtifactKey; label: string }> = [
  { key: "intent", label: "Intent" },
  { key: "scope", label: "Scope" },
  { key: "diagnosis", label: "Diagnosis" },
  { key: "plan", label: "Plan" },
  { key: "tests", label: "Tests" },
  { key: "qaPlan", label: "QA plan" },
  { key: "handoff", label: "Handoff" },
];

/** Everything the Dev drawer needs about the selected feature. */
export interface DevWorkItem {
  feature: string;
  item: FactoryItem | null;
  intakeRow: FactoryBoardRow | null;
  stationKey: FactoryStationKey | null;
  attention: FactoryAttention[];
  localArtifactsAvailable: boolean;
}

/** Derived facts shared by the header, the quick-action row and Overview. */
export interface DevFacts {
  activeStation: FactoryStationKey;
  activeStationIdx: number;
  title: string;
  priority: string | null;
  origin: { origin: "board" | "heal" | "feedback"; healId: string | null };
  needsApprove: boolean;
  needsRetry: boolean;
  canTake: boolean;
}

export function deriveDevFacts(work: DevWorkItem): DevFacts {
  const activeStation: FactoryStationKey = work.stationKey ?? "intake";
  const { item, intakeRow, feature } = work;
  return {
    activeStation,
    activeStationIdx: STATION_ORDER.indexOf(activeStation),
    title: item?.task ?? intakeRow?.task ?? "",
    priority: item?.priority ?? item?.boardPriority ?? intakeRow?.priority ?? null,
    origin: item
      ? { origin: item.origin, healId: item.healId ?? null }
      : intakeRow
        ? rowOrigin(intakeRow)
        : { origin: "board", healId: null },
    needsApprove: Boolean(
      item?.state === "approval_required" ||
        work.attention.some((entry) => entry.kind === "approval_required" && entry.feature === feature),
    ),
    needsRetry: Boolean(
      item?.state === "failed" ||
        work.attention.some((entry) => entry.kind === "failed" && entry.feature === feature),
    ),
    canTake: Boolean(intakeRow && !item),
  };
}

/** Title-row badges: priority, live station and origin/heal linkage. */
export function DevDrawerHeader({
  work,
  facts,
  actions,
  onClose,
}: {
  work: DevWorkItem;
  facts: DevFacts;
  actions: FeatureActions;
  onClose: () => void;
}): ReactNode {
  return (
    <div className="c-row" style={{ gap: 6 }}>
      {facts.priority ? (
        <Badge variant="secondary" className={priorityClass(facts.priority)}>
          {facts.priority}
        </Badge>
      ) : null}
      <Badge variant="outline" className={work.item?.running ? "c-tone-ok" : "c-tone-neutral"}>
        {factoryStationLabel(facts.activeStation)}
      </Badge>
      <OriginBadge
        origin={facts.origin.origin}
        healId={facts.origin.healId}
        onInspectHeal={
          actions.onInspectHeal
            ? (healId) => {
                onClose();
                actions.onInspectHeal?.(healId);
              }
            : undefined
        }
      />
    </div>
  );
}

/** Take / Approve / Retry / Open on Board / View Heal item, above the tabs. */
export function DevQuickActions({
  work,
  facts,
  actions,
  onClose,
}: {
  work: DevWorkItem;
  facts: DevFacts;
  actions: FeatureActions;
  onClose: () => void;
}): ReactNode {
  const t = S.agentLoop;
  const ins = t.inspector;
  const feature = work.feature;

  return (
    <div className="c-row" style={{ gap: 8 }}>
      {facts.canTake && actions.gate.available ? (
        <Button
          size="sm"
          variant="default"
          disabled={actions.busyKey === actionKey("orchestrator-take", feature)}
          onClick={() => actions.onAction("orchestrator-take", feature)}
        >
          <Icon name="arrow-right" />
          {actions.busyKey === actionKey("orchestrator-take", feature) ? t.intake.taking : t.intake.take}
        </Button>
      ) : null}
      {facts.needsApprove && actions.gate.available ? (
        <Button
          size="sm"
          variant="default"
          disabled={actions.busyKey === actionKey("orchestrator-approve", feature)}
          onClick={() => actions.onAction("orchestrator-approve", feature)}
        >
          <Icon name="check" />
          {t.attention.approve}
        </Button>
      ) : null}
      {facts.needsRetry && actions.gate.available ? (
        <Button
          size="sm"
          variant="outline"
          disabled={actions.busyKey === actionKey("orchestrator-requeue", feature)}
          onClick={() => actions.onAction("orchestrator-requeue", feature)}
        >
          <Icon name="refresh" />
          {t.attention.retry}
        </Button>
      ) : null}
      {actions.onSelectFeature ? (
        <Button
          size="sm"
          variant="outline"
          onClick={() => {
            onClose();
            actions.onSelectFeature?.(feature);
          }}
        >
          <Icon name="external-link" />
          {ins.openBoard}
        </Button>
      ) : null}
      {facts.origin.healId && actions.onInspectHeal ? (
        <Button
          size="sm"
          variant="outline"
          onClick={() => {
            onClose();
            actions.onInspectHeal?.(facts.origin.healId as string);
          }}
        >
          <Icon name="wrench" />
          {ins.viewHeal}
        </Button>
      ) : null}
    </div>
  );
}

function LifecycleStepper({ facts }: { facts: DevFacts }) {
  return (
    <ol className="c-stepper" aria-label={S.agentLoop.inspector.lifecycle}>
      {STATION_ORDER.map((station, index) => {
        const cls =
          index < facts.activeStationIdx
            ? "c-stepper-node c-stepper-node--done"
            : index === facts.activeStationIdx
              ? "c-stepper-node c-stepper-node--current"
              : "c-stepper-node";
        return (
          <li key={station} className={cls} aria-current={index === facts.activeStationIdx ? "step" : undefined}>
            <span>{factoryStationLabel(station)}</span>
          </li>
        );
      })}
    </ol>
  );
}

export function DevOverviewTab({
  work,
  facts,
  onOpenDocs,
}: {
  work: DevWorkItem;
  facts: DevFacts;
  onOpenDocs: (key: ArtifactKey) => void;
}): ReactNode {
  const t = S.agentLoop;
  const ins = t.inspector;
  const { item, intakeRow } = work;

  return (
    <div className="c-stack">
      <LifecycleStepper facts={facts} />

      {!item ? (
        <div className="c-alert c-alert--info" role="status">
          <Icon name="layers" />
          <p>{ins.intakeOnlyNote}</p>
        </div>
      ) : null}

      {item?.reason ? (
        <div className={`c-alert ${facts.needsRetry || facts.needsApprove ? "c-alert--danger" : "c-alert--amber"}`}>
          <Icon name="alert" />
          <div>
            <p style={{ fontWeight: 600 }}>{ins.reason}</p>
            <p className="c-small">{item.reason}</p>
          </div>
        </div>
      ) : null}

      <dl className="c-kv-grid">
        {[
          [ins.status, item ? (item.running ? t.factory.running : item.state) : intakeRow?.kind ?? ins.none, false],
          [ins.phase, item ? factoryPhaseLabel(item.phase) : factoryStationLabel("intake"), false],
          [ins.worker, item?.worker ?? ins.none, true],
          [ins.elapsed, item && item.elapsedMs !== null ? formatElapsed(item.elapsedMs) : ins.none, false],
          [
            ins.attempts,
            item
              ? item.retryBudget !== null
                ? `${item.attempts}/${item.retryBudget}`
                : String(item.attempts)
              : "0",
            false,
          ],
          [ins.gate, item?.gate ?? ins.none, true],
          [ins.landedSha, item?.landedSha ? item.landedSha.slice(0, 10) : ins.none, true],
          [ins.deploy, item?.deploy ?? ins.none, false],
          [ins.updatedAt, formatDateTime(item?.updatedAt ?? item?.enqueuedAt) ?? ins.none, false],
        ].map(([label, value, mono]) => (
          <div key={String(label)} className="c-kv-item">
            <dt>{String(label)}</dt>
            <dd className={mono ? "c-mono" : undefined}>{String(value)}</dd>
          </div>
        ))}
        <div className="c-kv-item">
          <dt>{ins.risk}</dt>
          <dd>
            {item?.risk ? (
              <Badge variant="outline" className={`c-tone-${riskTone(item.risk)}`}>
                {item.risk}
              </Badge>
            ) : (
              ins.none
            )}
          </dd>
        </div>
      </dl>

      {item?.dependsOn && item.dependsOn.length > 0 ? (
        <div className="c-stack c-stack--sm">
          <span className="c-small c-muted" style={{ fontWeight: 600 }}>
            {ins.dependencies}
          </span>
          <ul className="c-tag-list">
            {item.dependsOn.map((dep) => (
              <li key={dep}>{dep}</li>
            ))}
          </ul>
        </div>
      ) : null}

      <div className="c-stack c-stack--sm">
        <span className="c-small c-muted" style={{ fontWeight: 600 }}>
          {ins.artifactsChecklist}
        </span>
        <div className="c-artifact-pills">
          {CHECKLIST_KEYS.map((doc) => {
            const present = Boolean(item?.artifacts?.[doc.key]);
            return (
              <button
                key={doc.key}
                type="button"
                className="c-artifact-pill"
                onClick={() => onOpenDocs(doc.key)}
              >
                <span className={present ? "c-dot c-dot--on" : "c-dot"} aria-hidden="true" />
                <span>{doc.label}</span>
              </button>
            );
          })}
        </div>
        <span className="c-small c-muted">{ins.artifactsHint}</span>
      </div>
    </div>
  );
}

export function DevHistoryTab({ item }: { item: FactoryItem | null }): ReactNode {
  const ins = S.agentLoop.inspector;
  if (!item || item.history.length === 0) {
    return <div className="c-empty">{ins.historyEmpty}</div>;
  }
  return (
    <ul className="c-list">
      {item.history.map((entry, index) => (
        <li key={`${entry.from}-${entry.to}-${index}`}>
          <span className="c-small c-muted c-tabular" style={{ width: 136, flexShrink: 0 }}>
            {formatDateTime(entry.at) ?? ins.none}
          </span>
          <Badge variant="outline">
            {entry.from} → {entry.to}
          </Badge>
          {entry.reason ? <span className="c-small c-break">{entry.reason}</span> : null}
        </li>
      ))}
    </ul>
  );
}

export function DevWorkspaceTab({ item }: { item: FactoryItem | null }): ReactNode {
  const ins = S.agentLoop.inspector;
  const hasWorkspace = Boolean(
    item && (item.branch || item.worktree || item.owned.length > 0 || item.contracts.length > 0 || item.landedSha),
  );
  if (!item || !hasWorkspace) {
    return <div className="c-empty">{ins.workspaceEmpty}</div>;
  }
  return (
    <div className="c-stack">
      <dl className="c-kv-grid">
        <div className="c-kv-item">
          <dt>{ins.workspaceBranch}</dt>
          <dd className="c-mono">{item.branch ?? ins.none}</dd>
        </div>
        <div className="c-kv-item">
          <dt>{ins.landedSha}</dt>
          <dd className="c-mono">{item.landedSha ?? ins.none}</dd>
        </div>
        <div className="c-kv-item" style={{ gridColumn: "1 / -1" }}>
          <dt>{ins.workspaceWorktree}</dt>
          <dd className="c-mono">{item.worktree ?? ins.none}</dd>
        </div>
      </dl>

      {item.owned.length > 0 ? (
        <div className="c-stack c-stack--sm">
          <span className="c-small c-muted" style={{ fontWeight: 600 }}>
            {ins.workspaceOwned}
          </span>
          <ul className="c-tag-list">
            {item.owned.map((glob) => (
              <li key={glob}>{glob}</li>
            ))}
          </ul>
        </div>
      ) : null}

      {item.contracts.length > 0 ? (
        <div className="c-stack c-stack--sm">
          <span className="c-small c-muted" style={{ fontWeight: 600 }}>
            {ins.workspaceContracts}
          </span>
          <ul className="c-tag-list">
            {item.contracts.map((contract) => (
              <li key={contract}>{contract}</li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
