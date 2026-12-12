"use client";

/* Feedback-loop kill switch (F-138). */

import { S } from "@/components/console/strings";
import type { ControlState } from "@/lib/agent-loop";
import { ControlButton } from "./ControlButton";

export function FeedbackControls({
  controls,
  busyKey,
  onRun,
}: {
  controls: ControlState[];
  busyKey: string | null;
  onRun: (control: ControlState) => void;
}) {
  return (
    <section className="c-stack c-stack--sm" aria-labelledby="agent-loop-controls">
      <h2 id="agent-loop-controls" style={{ margin: 0, fontSize: 17, fontWeight: 600 }}>
        {S.agentLoop.controlsTitle}
      </h2>
      <div className="c-row">
        {controls.map((control) => (
          <ControlButton
            key={control.key}
            control={control}
            busy={busyKey === control.key}
            variant={control.key === "feedback-kill" ? "destructive" : "outline"}
            onRun={onRun}
          />
        ))}
      </div>
    </section>
  );
}
