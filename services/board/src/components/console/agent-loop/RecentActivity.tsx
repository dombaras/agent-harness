"use client";

/* Compact recent activity (F-175 Slice 1).
 *
 * Replaces the full Dev timeline card with the last five orchestrator/run-loop
 * events, one line each; `View all` expands in place. The complete timeline
 * stays reachable in the Details dock below.
 */

import { useState } from "react";
import { Button, Icon } from "@/components/console/primitives";
import { S } from "@/components/console/strings";
import { formatDateTime } from "@/lib/console-format";
import type { TimelineEntry } from "@/lib/agent-loop";
import { resultLabel } from "./labels";

const VISIBLE_ACTIVITY = 5;

function activityIcon(result: TimelineEntry["result"]): string {
  if (result === "pass") return "check";
  if (result === "fail") return "alert";
  return "clock";
}

export function RecentActivity({ timeline }: { timeline: TimelineEntry[] }) {
  const t = S.agentLoop.controlRoom;
  const [expanded, setExpanded] = useState(false);
  const visible = expanded ? timeline : timeline.slice(0, VISIBLE_ACTIVITY);

  return (
    <section className="c-activity" aria-label={t.recentActivity}>
      <div className="c-section-head">
        <h2>{t.recentActivity}</h2>
        {timeline.length > VISIBLE_ACTIVITY ? (
          <Button size="sm" variant="ghost" onClick={() => setExpanded((prev) => !prev)}>
            {expanded ? t.showLess : t.viewAll}
          </Button>
        ) : null}
      </div>

      {timeline.length === 0 ? (
        <p className="c-small c-muted c-run-empty">{S.agentLoop.timelineEmpty}</p>
      ) : (
        <ul className="c-list">
          {visible.map((entry, index) => {
            const time = formatDateTime(entry.at, "en-US", { timeStyle: "short" });
            return (
              <li key={`${entry.at}-${index}`}>
                <span className="c-small c-muted c-tabular c-activity-time">{time ?? entry.at}</span>
                <Icon
                  name={activityIcon(entry.result)}
                  label={resultLabel(entry.result)}
                  className={entry.result === "fail" ? "c-activity-fail" : undefined}
                />
                <span className="c-break" style={{ flex: 1, minWidth: 0 }}>
                  {entry.summary}
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
