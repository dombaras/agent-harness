"use client";

/* Dev Loop 1-row Mission Control Command Bar (F-173).
 *
 * Consolidates runner/autonomy status, queue summary, budget chip, and the
 * primary Dev operator actions (`Start runner`, `Pause`/`Resume`, `Preview run`,
 * `Runner log` quick toggle, `Refresh`) with zero Heal bleed.
 */

import { Badge, Button, Icon } from "@/components/console/primitives";
import { S } from "@/components/console/strings";
import { formatCostAmount, formatDateTime } from "@/lib/console-format";
import type { AgentLoopResponse, ControlState } from "@/lib/agent-loop";
import { ControlButton } from "./ControlButton";
import { runnerLabel } from "./labels";
import { PreviewResult } from "./PreviewResult";
import type { PreviewState } from "./preview";

export function DevCommandBar({
  data,
  busyKey,
  refreshing,
  preview,
  runnerLogActive,
  onControl,
  onPreview,
  onClearPreview,
  onToggleRunnerLog,
  onRefresh,
  onSelectFeature,
}: {
  data: AgentLoopResponse;
  busyKey: string | null;
  refreshing: boolean;
  preview: PreviewState;
  runnerLogActive: boolean;
  onControl: (control: ControlState) => void;
  onPreview: () => void;
  onClearPreview: () => void;
  onToggleRunnerLog: () => void;
  onRefresh: () => void;
  onSelectFeature?: (feature: string) => void;
}) {
  const t = S.agentLoop;
  const cmd = t.devCommand;
  const { orchestrator, runner, budget, enabled } = data;
  const runControl = data.controls.find((entry) => entry.key === "orchestrator-run");
  const pauseResumeControl = data.controls.find(
    (entry) => entry.key === (orchestrator.paused ? "orchestrator-resume" : "orchestrator-pause"),
  );

  const isRunning = runner.status === "advancing" || orchestrator.status === "running";
  const isPaused = orchestrator.paused;
  const dotClass = isPaused
    ? "c-dot c-dot--danger"
    : isRunning
      ? "c-dot c-dot--pulse"
      : !enabled
        ? "c-dot c-dot--warn"
        : "c-dot";

  const stateLabel = isPaused
    ? cmd.paused
    : !enabled
      ? cmd.autonomyOff
      : runnerLabel(runner.status);
  const stateTone = isPaused ? "c-tone-danger" : isRunning ? "c-tone-ok" : !enabled ? "c-tone-amber" : "c-tone-neutral";

  const queueSummary =
    orchestrator.activeCount > 0 || orchestrator.queuedCount > 0
      ? cmd.activeQueue
          .replace("{active}", String(orchestrator.activeCount))
          .replace("{queued}", String(orchestrator.queuedCount))
      : cmd.idle;

  const budgetText = budget.configured
    ? [
        budget.perRunUsd !== null ? cmd.budgetConfigured.replace("{perRun}", formatCostAmount(budget.perRunUsd, "USD")) : null,
        budget.monthlyUsd !== null ? cmd.budgetMonthly.replace("{monthly}", formatCostAmount(budget.monthlyUsd, "USD")) : null,
      ]
        .filter(Boolean)
        .join(" · ") || cmd.budgetUnset
    : cmd.budgetUnset;

  const updated = formatDateTime(data.generatedAt, "en-US", { timeStyle: "short" });

  return (
    <div className="c-stack c-stack--sm">
      <section className="c-command-bar" aria-label={cmd.title}>
        <div className="c-command-group">
          <h1 className="c-command-title">
            <span className={dotClass} aria-hidden="true" />
            <span>{cmd.title}</span>
          </h1>
          <Badge variant="outline" className={stateTone}>
            {stateLabel}
          </Badge>
          <span className="c-chip-inline" title={runner.detail ?? undefined}>
            {queueSummary}
          </span>
          <span className="c-chip-inline" title={budget.note}>
            <Icon name="shield" />
            <span>{budgetText}</span>
          </span>
          {updated ? (
            <span className="c-small c-muted c-tabular" title={data.generatedAt}>
              {t.lastUpdated.replace("{time}", updated)}
            </span>
          ) : null}
        </div>

        <div className="c-command-group">
          {data.localArtifactsAvailable && runControl ? (
            <ControlButton
              control={runControl}
              busy={busyKey === runControl.key}
              variant={runControl.available ? "default" : "outline"}
              onRun={onControl}
            />
          ) : null}
          {data.localArtifactsAvailable && pauseResumeControl ? (
            <ControlButton
              control={pauseResumeControl}
              busy={busyKey === pauseResumeControl.key}
              variant={orchestrator.paused ? "default" : "outline"}
              onRun={onControl}
            />
          ) : null}
          {data.localArtifactsAvailable ? (
            <Button variant="outline" size="sm" disabled={preview.loading} onClick={onPreview}>
              <Icon name={preview.loading ? "spinner" : "route"} className={preview.loading ? "c-spin" : undefined} />
              {preview.loading ? t.actions.previewRunning : t.actions.preview}
            </Button>
          ) : null}
          <Button
            variant="outline"
            size="sm"
            className={runnerLogActive ? "c-btn--active" : undefined}
            aria-pressed={runnerLogActive}
            onClick={onToggleRunnerLog}
          >
            <Icon name="terminal" />
            {cmd.runnerLog}
          </Button>
          <Button variant="outline" size="sm" disabled={refreshing} onClick={onRefresh} aria-label={t.refresh}>
            <Icon name="refresh" className={refreshing ? "c-spin" : undefined} />
            {t.refresh}
          </Button>
        </div>
      </section>

      {preview.error ? (
        <div className="c-alert c-alert--danger" role="alert">
          <Icon name="alert" />
          <p style={{ flex: 1 }}>{preview.error}</p>
          <Button size="sm" variant="ghost" onClick={onClearPreview}>
            {t.actions.dismiss}
          </Button>
        </div>
      ) : null}

      {preview.summary ? (
        <PreviewResult
          summary={preview.summary}
          onSelectFeature={onSelectFeature}
          onDismiss={onClearPreview}
        />
      ) : null}
    </div>
  );
}
