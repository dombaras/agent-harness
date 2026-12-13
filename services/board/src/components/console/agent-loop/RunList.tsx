"use client";

/* Active-run list with stage tracks (F-175 Slice 1).
 *
 * Replaces the 5-column pipeline. Each run answers "where is it?" in one
 * glance: id, task, current stage, elapsed, the 5-segment track, then only the
 * exceptions/live context that help triage. At most six rows before overflow.
 */

import { useState } from "react";
import { Button, Icon } from "@/components/console/primitives";
import { S } from "@/components/console/strings";
import type { FactoryItem, FactoryStation } from "@/lib/agent-loop-factory";
import { LOOP_STAGES, runCondition, stageIndex } from "@/lib/agent-loop-view-model";
import { actionKey } from "./actions";
import { formatRelativeAge } from "./labels";
import { OriginBadge } from "./OriginBadge";
import { StageTrack } from "./StageTrack";
import type { FeatureActions } from "./types";

const MAX_VISIBLE_RUNS = 6;
const MISSING = S.agentLoop.inspector.none;

function RunRow({
  item,
  actions,
  onOpen,
}: {
  item: FactoryItem;
  actions: FeatureActions;
  onOpen: (feature: string) => void;
}) {
  const t = S.agentLoop.controlRoom;
  const index = stageIndex(item);
  const stageLabel = index === null ? MISSING : t.stages[LOOP_STAGES[index]];
  const elapsed = item.elapsedMs === null ? MISSING : formatRelativeAge(item.elapsedMs);
  const task = item.task || MISSING;
  const retryText =
    item.attempts > 0
      ? item.retryBudget !== null
        ? S.agentLoop.pipeline.retries
            .replace("{attempts}", String(item.attempts))
            .replace("{budget}", String(item.retryBudget))
        : S.agentLoop.pipeline.attemptsOnly.replace("{attempts}", String(item.attempts))
      : null;
  const dotClass = item.stalled || item.state === "failed" || item.state === "quarantined"
    ? "c-dot c-dot--danger"
    : item.running
      ? "c-dot c-dot--pulse"
      : "c-dot";
  /* Each row states its condition in plain words: a stalled run names the age
   * since its last journal update, a queued run has no worker yet, and a failed
   * run keeps its recorded reason (F-178). */
  const statusText = (() => {
    const condition = runCondition(item);
    if (condition === "stalled") {
      return t.stalled.replace(
        "{age}",
        item.stalledForMs === null ? MISSING : formatRelativeAge(item.stalledForMs),
      );
    }
    if (condition === "queued") return t.queuedNotStarted;
    return item.reason;
  })();
  const retryBusy = actions.busyKey === actionKey("orchestrator-retry", item.feature);
  const startBusy = actions.busyKey === actionKey("orchestrator-run", item.feature);

  return (
    <article className="c-run-row" onClick={() => onOpen(item.feature)}>
      <div className="c-run-line">
        <span className={dotClass} aria-hidden="true" />
        <button
          type="button"
          className="c-card-trigger c-mono c-run-id"
          aria-label={t.openFeature.replace("{feature}", item.feature)}
          onClick={(event) => {
            event.stopPropagation();
            onOpen(item.feature);
          }}
        >
          {item.feature}
        </button>
        <p className="c-run-task c-truncate" title={task}>
          {task}
        </p>
        <span className="c-run-stage">{stageLabel}</span>
        <span className="c-run-elapsed c-tabular">{elapsed}</span>
      </div>

      <StageTrack item={item} />

      <div className="c-run-foot">
        {item.worker ? (
          <span className="c-small c-muted c-mono c-truncate" title={item.worker}>
            {item.worker}
          </span>
        ) : null}
        {retryText ? <span className="c-small c-muted c-tabular">{retryText}</span> : null}
        {item.origin !== "board" ? (
          <OriginBadge origin={item.origin} healId={item.healId} onInspectHeal={actions.onInspectHeal} />
        ) : null}
        {item.retryable && actions.gate.available ? (
          <Button
            size="sm"
            variant="default"
            className="c-ms-auto"
            disabled={retryBusy}
            onClick={(event) => {
              event.stopPropagation();
              actions.onAction("orchestrator-retry", item.feature);
            }}
          >
            <Icon name="refresh" />
            {t.retry}
          </Button>
        ) : null}
        {item.startable && actions.gate.available ? (
          <Button
            size="sm"
            variant="default"
            className="c-ms-auto"
            disabled={startBusy}
            onClick={(event) => {
              event.stopPropagation();
              actions.onAction("orchestrator-run", item.feature);
            }}
          >
            <Icon name="play" />
            {t.startRun}
          </Button>
        ) : null}
        <Button
          size="sm"
          variant="outline"
          className={item.retryable || item.startable ? undefined : "c-ms-auto"}
          onClick={(event) => {
            event.stopPropagation();
            onOpen(item.feature);
          }}
        >
          <Icon name="file-text" />
          {t.open}
        </Button>
      </div>

      {statusText ? (
        <p className={`c-reason-note${item.stalled ? " c-reason-note--danger" : ""}`}>{statusText}</p>
      ) : null}
    </article>
  );
}

export function RunList({
  stations,
  actions,
  onOpen,
}: {
  stations: FactoryStation[];
  actions: FeatureActions;
  onOpen: (feature: string) => void;
}) {
  const t = S.agentLoop.controlRoom;
  const [expanded, setExpanded] = useState(false);
  const items = stations
    .filter((station) => station.key !== "intake")
    .flatMap((station) => station.items);
  const visible = expanded ? items : items.slice(0, MAX_VISIBLE_RUNS);

  return (
    <section className="c-run-section" aria-label={t.activeRuns}>
      <div className="c-section-head">
        <h2>{t.activeRuns}</h2>
        <span className="c-small c-muted c-tabular">{items.length}</span>
      </div>

      {items.length === 0 ? (
        <p className="c-small c-muted c-run-empty">{t.noActive}</p>
      ) : (
        <div className="c-run-list">
          {visible.map((item, index) => (
            <RunRow
              key={`${item.feature}-${item.phase}-${index}`}
              item={item}
              actions={actions}
              onOpen={onOpen}
            />
          ))}
        </div>
      )}

      {items.length > MAX_VISIBLE_RUNS ? (
        <div className="c-run-more">
          <Button size="sm" variant="ghost" onClick={() => setExpanded((prev) => !prev)}>
            <Icon name={expanded ? "chevron-left" : "chevron-right"} />
            {expanded ? t.showLess : t.viewAll}
          </Button>
        </div>
      ) : null}
    </section>
  );
}
