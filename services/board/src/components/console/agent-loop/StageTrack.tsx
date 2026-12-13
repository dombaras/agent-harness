"use client";

/* Five-segment run stage track (F-175 Slice 1).
 *
 * Plan → Implement → Verify → Land → Deploy. Filled = done, pulsing = current,
 * muted = pending. The pulse is pure CSS and stops under reduced motion.
 */

import { S } from "@/components/console/strings";
import type { FactoryItem } from "@/lib/agent-loop-factory";
import { buildStageTrack } from "@/lib/agent-loop-view-model";

export function StageTrack({ item }: { item: Pick<FactoryItem, "phase" | "state"> }) {
  const t = S.agentLoop.controlRoom;
  const segments = buildStageTrack(item);

  return (
    <ol className="c-stage-track" aria-label={t.stage}>
      {segments.map((segment) => {
        const label = t.stages[segment.key];
        return (
          <li
            key={segment.key}
            className={`c-stage-seg c-stage-seg--${segment.state}`}
            aria-current={segment.state === "current" ? "step" : undefined}
          >
            <span className="c-stage-dot" aria-hidden="true" />
            <span>{label}</span>
          </li>
        );
      })}
    </ol>
  );
}
