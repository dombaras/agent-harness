"use client";

/* Orchestrator actions strip (F-138, extended by F-157).
 *
 * Start/pause/resume (with the inline confirmation from `ControlButton`) plus
 * the read-only "Preview run" trigger. The run control is the console's only
 * way to start the detached loop; the preview result renders inline below the
 * buttons — never in a native popup.
 */

import { Button, Icon } from "@/components/console/primitives";
import { S } from "@/components/console/strings";
import type { ControlState } from "@/lib/agent-loop";
import { ControlButton } from "./ControlButton";
import { PreviewResult } from "./PreviewResult";
import type { PreviewState } from "./preview";

export function RunActions({
  runControl,
  control,
  busyKey,
  onControl,
  preview,
  onPreview,
  onSelectFeature,
}: {
  runControl: ControlState | undefined;
  control: ControlState | undefined;
  busyKey: string | null;
  onControl: (control: ControlState) => void;
  preview: PreviewState;
  onPreview: () => void;
  onSelectFeature?: (feature: string) => void;
}) {
  const t = S.agentLoop;
  return (
    <div className="c-stack c-stack--sm">
      <div className="c-row" style={{ gap: 12 }}>
        {runControl ? (
          <ControlButton control={runControl} busy={busyKey === runControl.key} onRun={onControl} />
        ) : null}
        {control ? (
          <ControlButton control={control} busy={busyKey === control.key} onRun={onControl} />
        ) : null}
        <Button variant="outline" size="sm" disabled={preview.loading} onClick={onPreview}>
          <Icon name={preview.loading ? "spinner" : "route"} className={preview.loading ? "c-spin" : undefined} />
          {preview.loading ? t.actions.previewRunning : t.actions.preview}
        </Button>
      </div>

      {preview.error ? (
        <div className="c-alert c-alert--danger" role="alert">
          <Icon name="alert" />
          <p>{preview.error}</p>
        </div>
      ) : null}

      {preview.summary ? <PreviewResult summary={preview.summary} onSelectFeature={onSelectFeature} /> : null}
    </div>
  );
}
