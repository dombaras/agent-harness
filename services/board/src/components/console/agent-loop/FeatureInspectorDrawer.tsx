"use client";

/* Slide-over Feature Inspector Drawer (F-173).
 *
 * Inspects any Intake or active Pipeline feature without leaving the console:
 * 6-stage lifecycle stepper, quick actions, Overview + clickable artifact
 * checklist, on-demand Artifacts viewer, transition History, and Workspace git
 * & ownership metadata.
 */

import { useEffect, useState } from "react";
import { Badge, Button, Drawer, Icon } from "@/components/console/primitives";
import { S } from "@/components/console/strings";
import type { ArtifactKey } from "@/lib/agent-loop-artifacts";
import type { FactoryAttention, FactoryBoardRow, FactoryItem, FactoryStationKey } from "@/lib/agent-loop-factory";
import { formatDateTime, formatElapsed } from "@/lib/console-format";
import { actionKey } from "./actions";
import { FeatureArtifactsTab } from "./FeatureArtifactsTab";
import { factoryPhaseLabel, factoryStationLabel, priorityClass, riskTone, rowOrigin } from "./labels";
import { OriginBadge } from "./OriginBadge";
import type { FeatureActions } from "./types";

type DrawerTab = "overview" | "artifacts" | "history" | "workspace";

const STATION_ORDER: readonly FactoryStationKey[] = ["intake", "design", "implement", "verify", "land", "deploy"];

const CHECKLIST_KEYS: ReadonlyArray<{ key: ArtifactKey; label: string }> = [
  { key: "intent", label: "Intent" },
  { key: "scope", label: "Scope" },
  { key: "diagnosis", label: "Diagnosis" },
  { key: "plan", label: "Plan" },
  { key: "tests", label: "Tests" },
  { key: "qaPlan", label: "QA plan" },
  { key: "handoff", label: "Handoff" },
];

export function FeatureInspectorDrawer({
  feature,
  item,
  intakeRow,
  stationKey,
  attention,
  localArtifactsAvailable,
  actions,
  onClose,
}: {
  feature: string | null;
  item: FactoryItem | null;
  intakeRow: FactoryBoardRow | null;
  stationKey: FactoryStationKey | null;
  attention: FactoryAttention[];
  localArtifactsAvailable: boolean;
  actions: FeatureActions;
  onClose: () => void;
}) {
  const t = S.agentLoop;
  const ins = t.inspector;
  const [tab, setTab] = useState<DrawerTab>("overview");
  const [selectedArtifact, setSelectedArtifact] = useState<ArtifactKey>("intent");

  useEffect(() => {
    setTab("overview");
  }, [feature]);

  const activeStation: FactoryStationKey = stationKey ?? "intake";
  const activeStationIdx = STATION_ORDER.indexOf(activeStation);
  const titleText = item?.task ?? intakeRow?.task ?? "";
  const priority = item?.priority ?? item?.boardPriority ?? intakeRow?.priority ?? null;
  const originInfo = item
    ? { origin: item.origin, healId: item.healId ?? null }
    : intakeRow
      ? rowOrigin(intakeRow)
      : { origin: "board" as const, healId: null };

  const needsApprove = Boolean(
    feature &&
      (item?.state === "approval_required" ||
        attention.some((entry) => entry.kind === "approval_required" && entry.feature === feature)),
  );
  const needsRetry = Boolean(
    feature &&
      (item?.state === "failed" ||
        attention.some((entry) => entry.kind === "failed" && entry.feature === feature)),
  );
  const canTake = Boolean(feature && intakeRow && !item);

  const openArtifactTab = (key: ArtifactKey) => {
    setSelectedArtifact(key);
    setTab("artifacts");
  };

  return (
    <Drawer
      open={Boolean(feature)}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={<span className="c-mono">{feature ?? ""}</span>}
      subtitle={titleText || undefined}
      headerBadge={
        feature ? (
          <div className="c-row" style={{ gap: 6 }}>
            {priority ? (
              <Badge variant="secondary" className={priorityClass(priority)}>
                {priority}
              </Badge>
            ) : null}
            <Badge variant="outline" className={item?.running ? "c-tone-ok" : "c-tone-neutral"}>
              {factoryStationLabel(activeStation)}
            </Badge>
            <OriginBadge
              origin={originInfo.origin}
              healId={originInfo.healId}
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
        ) : null
      }
    >
      {feature ? (
        <>
          <ol className="c-stepper" aria-label={ins.lifecycle}>
            {STATION_ORDER.map((st, index) => {
              const cls =
                index < activeStationIdx
                  ? "c-stepper-node c-stepper-node--done"
                  : index === activeStationIdx
                    ? "c-stepper-node c-stepper-node--current"
                    : "c-stepper-node";
              return (
                <li key={st} className={cls} aria-current={index === activeStationIdx ? "step" : undefined}>
                  <span>{factoryStationLabel(st)}</span>
                </li>
              );
            })}
          </ol>

          <div className="c-row" style={{ gap: 8 }}>
            {canTake && actions.gate.available ? (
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
            {needsApprove && actions.gate.available ? (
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
            {needsRetry && actions.gate.available ? (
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
            {originInfo.healId && actions.onInspectHeal ? (
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  onClose();
                  actions.onInspectHeal?.(originInfo.healId as string);
                }}
              >
                <Icon name="wrench" />
                {ins.viewHeal}
              </Button>
            ) : null}
          </div>

          <div className="c-tabs-bar" role="tablist" aria-label="Feature inspector tabs">
            {(["overview", "artifacts", "history", "workspace"] as DrawerTab[]).map((tabId) => (
              <button
                key={tabId}
                type="button"
                role="tab"
                className="c-tab-btn"
                aria-selected={tab === tabId}
                onClick={() => setTab(tabId)}
              >
                {ins.tabs[tabId]}
              </button>
            ))}
          </div>

          {tab === "overview" ? (
            <div className="c-stack">
              {!item ? (
                <div className="c-alert c-alert--info" role="status">
                  <Icon name="layers" />
                  <p>{ins.intakeOnlyNote}</p>
                </div>
              ) : null}

              {item?.reason ? (
                <div className={`c-alert ${needsRetry || needsApprove ? "c-alert--danger" : "c-alert--amber"}`}>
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
                        onClick={() => openArtifactTab(doc.key)}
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
          ) : null}

          {tab === "artifacts" ? (
            <FeatureArtifactsTab
              feature={feature}
              initialKey={selectedArtifact}
              localArtifactsAvailable={localArtifactsAvailable}
            />
          ) : null}

          {tab === "history" ? (
            item && item.history.length > 0 ? (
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
            ) : (
              <div className="c-empty">{ins.historyEmpty}</div>
            )
          ) : null}

          {tab === "workspace" ? (
            item && (item.branch || item.worktree || item.owned.length > 0 || item.contracts.length > 0 || item.landedSha) ? (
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
            ) : (
              <div className="c-empty">{ins.workspaceEmpty}</div>
            )
          ) : null}
        </>
      ) : null}
    </Drawer>
  );
}
