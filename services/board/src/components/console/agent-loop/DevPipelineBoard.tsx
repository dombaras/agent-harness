"use client";

/* Horizontal 5-station Dev Loop Pipeline (Design -> Implement -> Verify -> Land -> Deploy) (F-173). */

import { Badge, Button, Icon } from "@/components/console/primitives";
import { S } from "@/components/console/strings";
import { formatElapsed } from "@/lib/console-format";
import type {
  FactoryAttention,
  FactoryItem,
  FactoryStation,
  FactoryStationKey,
} from "@/lib/agent-loop-factory";
import { actionKey, type FeatureActionKey } from "./actions";
import { factoryStationLabel, priorityClass, riskTone } from "./labels";
import { OriginBadge } from "./OriginBadge";
import type { FeatureActions } from "./types";

const PIPELINE_KEYS: FactoryStationKey[] = ["design", "implement", "verify", "land", "deploy"];

interface StepDot {
  label: string;
  state: "done" | "active" | "pending";
}

function buildDesignStepDots(item: FactoryItem, stationKey: FactoryStationKey): StepDot[] {
  if (item.steps && item.steps.length > 0) {
    const activeIndex = item.step ?? 0;
    return item.steps.slice(0, 5).map((stepName, index) => ({
      label: stepName,
      state: index < activeIndex ? "done" : index === activeIndex ? "active" : "pending",
    }));
  }
  if (stationKey === "design" && item.artifacts) {
    const checklist = item.artifacts;
    const items: Array<{ label: string; present: boolean }> = [
      { label: S.agentLoop.pipeline.designSteps.intent, present: checklist.intent },
      { label: S.agentLoop.pipeline.designSteps.scope, present: checklist.scope },
      { label: S.agentLoop.pipeline.designSteps.plan, present: checklist.plan },
      { label: S.agentLoop.pipeline.designSteps.qa, present: checklist.qaPlan || checklist.tests },
    ];
    let markedActive = false;
    return items.map((entry) => {
      if (entry.present) return { label: entry.label, state: "done" };
      if (!markedActive) {
        markedActive = true;
        return { label: entry.label, state: item.running ? "active" : "pending" };
      }
      return { label: entry.label, state: "pending" };
    });
  }
  return [];
}

function primaryCtaFor(
  item: FactoryItem,
  attention: FactoryAttention[],
): { action: FeatureActionKey; label: string; variant: "default" | "outline" } | null {
  const needsApprove =
    item.state === "approval_required" ||
    attention.some((entry) => entry.kind === "approval_required" && entry.feature === item.feature);
  if (needsApprove) {
    return { action: "orchestrator-approve", label: S.agentLoop.attention.approve, variant: "default" };
  }
  const failed =
    item.state === "failed" ||
    attention.some((entry) => entry.kind === "failed" && entry.feature === item.feature);
  if (failed) {
    return { action: "orchestrator-requeue", label: S.agentLoop.attention.retry, variant: "outline" };
  }
  return null;
}

function PipelineCard({
  item,
  stationKey,
  attention,
  actions,
  onInspect,
}: {
  item: FactoryItem;
  stationKey: FactoryStationKey;
  attention: FactoryAttention[];
  actions: FeatureActions;
  onInspect: (feature: string) => void;
}) {
  const t = S.agentLoop;
  const elapsed = item.elapsedMs === null ? t.factory.elapsedUnknown : formatElapsed(item.elapsedMs);
  const stepDots = buildDesignStepDots(item, stationKey);
  const cta = primaryCtaFor(item, attention);
  const ctaBusy = cta ? actions.busyKey === actionKey(cta.action, item.feature) : false;
  const priority = item.priority ?? item.boardPriority;
  const riskClass = item.risk ? `c-tone-${riskTone(item.risk)}` : "";
  const isAttention = cta !== null || item.state === "failed" || item.state === "quarantined";
  const cardClass = [
    "c-pipeline-card",
    item.running ? "c-pipeline-card--running" : "",
    isAttention ? "c-pipeline-card--attention" : "",
  ]
    .filter(Boolean)
    .join(" ");

  const retryText =
    item.attempts > 0
      ? item.retryBudget !== null
        ? t.pipeline.retries
            .replace("{attempts}", String(item.attempts))
            .replace("{budget}", String(item.retryBudget))
        : t.pipeline.attemptsOnly.replace("{attempts}", String(item.attempts))
      : null;

  return (
    <article className={cardClass} onClick={() => onInspect(item.feature)}>
      <div className="c-row" style={{ gap: 6 }}>
        <span className={item.running ? "c-dot c-dot--pulse" : isAttention ? "c-dot c-dot--danger" : "c-dot"} aria-hidden="true" />
        <button
          type="button"
          className="c-card-trigger c-mono"
          style={{ fontWeight: 700, fontSize: 12 }}
          aria-label={t.pipeline.inspectCard.replace("{feature}", item.feature)}
          onClick={(event) => {
            event.stopPropagation();
            onInspect(item.feature);
          }}
        >
          {item.feature}
        </button>
        {priority ? (
          <Badge variant="secondary" className={priorityClass(priority)}>
            {priority}
          </Badge>
        ) : null}
        {item.risk && /high|med/i.test(item.risk) ? (
          <Badge variant="outline" className={riskClass}>
            {item.risk}
          </Badge>
        ) : null}
        <span className="c-ms-auto c-small c-muted c-tabular">{elapsed}</span>
      </div>

      {item.task ? <p className="c-pipeline-card-title c-clamp-2 c-break">{item.task}</p> : null}

      {item.origin !== "board" ? (
        <div className="c-row" style={{ gap: 5 }}>
          <OriginBadge origin={item.origin} healId={item.healId} onInspectHeal={actions.onInspectHeal} />
        </div>
      ) : null}

      {stepDots.length > 0 ? (
        <div className="c-step-dots" aria-label="Design step progress">
          {stepDots.map((dot) => (
            <span
              key={dot.label}
              className={`c-step-pill${dot.state === "done" ? " c-step-pill--done" : dot.state === "active" ? " c-step-pill--active" : ""}`}
            >
              {dot.state === "done" ? "✓" : dot.state === "active" ? "●" : "○"} {dot.label}
            </span>
          ))}
        </div>
      ) : null}

      <div className="c-row" style={{ gap: 6 }}>
        <Badge variant="outline" className={item.running ? "c-tone-ok" : "c-tone-neutral"}>
          {item.running ? t.factory.running : item.state}
        </Badge>
        {item.worker ? (
          <span className="c-small c-muted c-mono c-truncate" title={item.worker}>
            {item.worker}
          </span>
        ) : null}
        {retryText ? (
          <Badge variant="outline" className="c-tone-amber c-ms-auto">
            {retryText}
          </Badge>
        ) : null}
      </div>

      {item.reason ? (
        <p className={`c-reason-note${isAttention ? " c-reason-note--danger" : ""}`}>{item.reason}</p>
      ) : null}

      {cta && actions.gate.available ? (
        <div className="c-row" style={{ paddingTop: 2 }}>
          <Button
            size="sm"
            variant={cta.variant}
            disabled={ctaBusy}
            onClick={(event) => {
              event.stopPropagation();
              actions.onAction(cta.action, item.feature);
            }}
          >
            <Icon name={cta.action === "orchestrator-approve" ? "check" : "refresh"} />
            {ctaBusy ? t.attention.working : cta.label}
          </Button>
        </div>
      ) : null}
    </article>
  );
}

export function DevPipelineBoard({
  stations,
  attention,
  actions,
  onInspectFeature,
}: {
  stations: FactoryStation[];
  attention: FactoryAttention[];
  actions: FeatureActions;
  onInspectFeature: (feature: string) => void;
}) {
  const byKey = new Map(stations.map((station) => [station.key, station]));

  return (
    <section className="c-pipeline-scroll" aria-label={S.agentLoop.pipeline.label}>
      <div className="c-pipeline-board">
        {PIPELINE_KEYS.map((key) => {
          const station = byKey.get(key);
          const items = station?.items ?? [];
          const hasRunning = items.some((item) => item.running);
          return (
            <div key={key} className="c-pipeline-col" aria-label={factoryStationLabel(key)}>
              <header className="c-pipeline-col-head">
                <h2 className="c-pipeline-col-title">
                  {hasRunning ? <span className="c-dot c-dot--pulse" aria-hidden="true" /> : null}
                  <span>{factoryStationLabel(key)}</span>
                </h2>
                <Badge variant={hasRunning ? "default" : "secondary"}>{items.length}</Badge>
              </header>
              <div className="c-pipeline-col-body">
                {items.length === 0 ? (
                  <div className="c-station-idle">{S.agentLoop.factory.stationEmpty}</div>
                ) : (
                  items.map((item, index) => (
                    <PipelineCard
                      key={`${item.feature}-${item.phase}-${index}`}
                      item={item}
                      stationKey={key}
                      attention={attention}
                      actions={actions}
                      onInspect={onInspectFeature}
                    />
                  ))
                )}
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}
