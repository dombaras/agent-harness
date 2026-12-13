"use client";

/* Loop header: one status sentence, one primary control (F-175 Slice 1).
 *
 * Answers "is it running?" without a badge farm: dot + sentence, queued count,
 * relative refresh age. Every secondary action moves into the compact `⋯`
 * menu. Preview output stays inline under the header instead of a new card.
 */

import { useEffect, useState, type MouseEvent } from "react";
import { Button, Icon } from "@/components/console/primitives";
import { S } from "@/components/console/strings";
import type { AgentLoopResponse, ControlState } from "@/lib/agent-loop";
import type { FactoryItem } from "@/lib/agent-loop-factory";
import { LOOP_STAGES, pickRunningItem, stageIndex } from "@/lib/agent-loop-view-model";
import { ControlButton } from "./ControlButton";
import { formatRelativeAge } from "./labels";
import { PreviewResult } from "./PreviewResult";
import type { PreviewState } from "./preview";

const MISSING = S.agentLoop.inspector.none;

function activeItems(data: AgentLoopResponse): FactoryItem[] {
  return data.factory.stations
    .filter((station) => station.key !== "intake")
    .flatMap((station) => station.items);
}

export function LoopHeader({
  data,
  busyKey,
  refreshing,
  preview,
  onControl,
  onPreview,
  onClearPreview,
  onRefresh,
  onOpenLiveLog,
  onOpenCapacity,
  onSelectFeature,
}: {
  data: AgentLoopResponse;
  busyKey: string | null;
  refreshing: boolean;
  preview: PreviewState;
  onControl: (control: ControlState) => void;
  onPreview: () => void;
  onClearPreview: () => void;
  onRefresh: () => void;
  onOpenLiveLog: () => void;
  onOpenCapacity: () => void;
  onSelectFeature?: (feature: string) => void;
}) {
  const t = S.agentLoop.controlRoom;
  const { orchestrator, runner, enabled } = data;
  const isPaused = orchestrator.paused;
  const isRunning = runner.status === "advancing" || orchestrator.status === "running";
  const items = activeItems(data);
  /* Never name a feature unless it is actually executing: the first item in
   * station order may be an old failure, and calling that "Running" is a lie. */
  const runningItem = pickRunningItem(items);
  const needsCount = data.factory.attention.filter(
    (entry) =>
      entry.kind === "approval_required" ||
      entry.kind === "failed" ||
      entry.kind === "quarantined",
  ).length;

  const controls = new Map(data.controls.map((control) => [control.key, control]));
  const restartControl = data.localArtifactsAvailable ? controls.get("service-restart") : undefined;
  const primaryKey = isPaused
    ? "orchestrator-resume"
    : isRunning
      ? "orchestrator-pause"
      : "orchestrator-run";
  const primaryControl =
    controls.get(primaryKey) ??
    controls.get(isRunning ? "orchestrator-run" : "orchestrator-resume") ??
    controls.get("orchestrator-pause");

  const dotClass = isPaused
    ? "c-dot c-dot--danger"
    : isRunning
      ? "c-dot c-dot--pulse"
      : !enabled || needsCount > 0
        ? "c-dot c-dot--warn"
        : "c-dot";

  let sentence: string = S.agentLoop.status.idle;
  if (isPaused) {
    sentence = orchestrator.reason
      ? t.pausedReason.replace("{reason}", orchestrator.reason)
      : S.agentLoop.status.paused;
  } else if (isRunning) {
    if (runningItem) {
      const index = stageIndex(runningItem);
      sentence = t.runningStatus
        .replace("{feature}", runningItem.feature)
        .replace("{stage}", index === null ? MISSING : t.stages[LOOP_STAGES[index]])
        .replace(
          "{elapsed}",
          runningItem.elapsedMs === null ? MISSING : formatRelativeAge(runningItem.elapsedMs),
        );
    } else {
      sentence = t.runnerWaiting;
    }
  } else if (!enabled) {
    sentence = t.autonomyOff;
  } else if (needsCount > 0) {
    sentence = t.needsSummary.replace("{count}", String(needsCount));
  }

  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    setNow(Date.now());
    const id = window.setInterval(() => setNow(Date.now()), 5_000);
    return () => window.clearInterval(id);
  }, []);

  const refreshedMs = Date.parse(data.factory.refreshedAt);
  const updated =
    now !== null && Number.isFinite(refreshedMs)
      ? formatRelativeAge(Math.max(0, now - refreshedMs))
      : null;

  const closeMenu = (event: MouseEvent<HTMLButtonElement>) => {
    event.currentTarget.closest("details")?.removeAttribute("open");
  };

  return (
    <div className="c-stack c-stack--sm">
      <section className="c-command-bar c-loop-header" aria-label={S.agentLoop.devCommand.title}>
        <div className="c-command-group">
          <h1 className="c-loop-status">
            <span className={dotClass} aria-hidden="true" />
            <span role="status" aria-live="polite">
              {sentence}
            </span>
          </h1>
          <span className="c-small c-muted c-tabular">
            {t.queued.replace("{count}", String(orchestrator.queuedCount))}
          </span>
          {updated ? (
            <span className="c-small c-muted c-tabular" title={data.factory.refreshedAt}>
              {t.updated.replace("{time}", updated)}
            </span>
          ) : (
            <span className="c-small c-muted c-tabular">{t.updated.replace("{time}", MISSING)}</span>
          )}
        </div>

        <div className="c-command-group">
          {data.localArtifactsAvailable && primaryControl ? (
            <ControlButton
              control={primaryControl}
              busy={busyKey === primaryControl.key}
              variant="default"
              onRun={onControl}
            />
          ) : null}

          {restartControl ? (
            <ControlButton
              control={restartControl}
              busy={busyKey === restartControl.key}
              variant="outline"
              onRun={onControl}
            />
          ) : null}

          <details className="c-menu">
            <summary className="c-btn c-btn--outline c-btn--sm c-menu-summary" aria-label={t.more}>
              <Icon name="more" />
            </summary>
            <div className="c-menu-pop">
              <button
                type="button"
                className="c-menu-item"
                disabled={preview.loading}
                onClick={(event) => {
                  closeMenu(event);
                  onPreview();
                }}
              >
                <Icon name={preview.loading ? "spinner" : "route"} className={preview.loading ? "c-spin" : undefined} />
                {preview.loading ? S.agentLoop.actions.previewRunning : S.agentLoop.actions.preview}
              </button>
              <button
                type="button"
                className="c-menu-item"
                disabled={refreshing}
                onClick={(event) => {
                  closeMenu(event);
                  onRefresh();
                }}
              >
                <Icon name="refresh" className={refreshing ? "c-spin" : undefined} />
                {S.agentLoop.refresh}
              </button>
              <div className="c-menu-sep" role="separator" />
              <button
                type="button"
                className="c-menu-item"
                onClick={(event) => {
                  closeMenu(event);
                  onOpenLiveLog();
                }}
              >
                <Icon name="terminal" />
                {t.openLiveLog}
              </button>
              <button
                type="button"
                className="c-menu-item"
                onClick={(event) => {
                  closeMenu(event);
                  onOpenCapacity();
                }}
              >
                <Icon name="cpu" />
                {t.capacityHealth}
              </button>
            </div>
          </details>
        </div>
      </section>

      {preview.error ? (
        <div className="c-alert c-alert--danger" role="alert">
          <Icon name="alert" />
          <p style={{ flex: 1 }}>{preview.error}</p>
          <Button size="sm" variant="ghost" onClick={onClearPreview}>
            {S.agentLoop.actions.dismiss}
          </Button>
        </div>
      ) : null}

      {preview.summary ? (
        <PreviewResult summary={preview.summary} onSelectFeature={onSelectFeature} onDismiss={onClearPreview} />
      ) : null}
    </div>
  );
}
