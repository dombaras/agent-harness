"use client";

/* Filtered lane timeline view (F-138, F-173).
 *
 * Supports both embedded mode (inside Dev OperationsDock) and standalone card
 * mode (inside HealLoopWorkspace).
 */

import { Badge, Card, CardContent } from "@/components/console/primitives";
import { S } from "@/components/console/strings";
import { formatDateTime } from "@/lib/console-format";
import type { TimelineEntry } from "@/lib/agent-loop";
import { laneLabel, resultLabel, resultVariant } from "./labels";

function TimelineRow({ entry }: { entry: TimelineEntry }) {
  const time = formatDateTime(entry.at, "en-US", { timeStyle: "short" });
  return (
    <li>
      <span className="c-small c-muted c-tabular" style={{ width: 130, flexShrink: 0 }}>
        {time ?? entry.at}
      </span>
      <Badge variant="outline">{laneLabel(entry.lane)}</Badge>
      <span className="c-break" style={{ flex: 1, minWidth: 0 }}>
        {entry.summary}
      </span>
      <Badge variant={resultVariant(entry.result)}>{resultLabel(entry.result)}</Badge>
    </li>
  );
}

export function TimelineCard({
  timeline,
  embedded = false,
  title = S.agentLoop.timelineTitle,
}: {
  timeline: TimelineEntry[];
  embedded?: boolean;
  title?: string;
}) {
  const list =
    timeline.length === 0 ? (
      <p className="c-small c-muted" style={{ margin: 0 }}>
        {S.agentLoop.timelineEmpty}
      </p>
    ) : (
      <ul className="c-list">
        {timeline.map((entry, index) => (
          <TimelineRow key={`${entry.at}-${index}`} entry={entry} />
        ))}
      </ul>
    );

  if (embedded) return list;

  return (
    <section className="c-stack c-stack--sm" aria-label={title}>
      <h2 style={{ margin: 0, fontSize: 15, fontWeight: 700 }}>{title}</h2>
      <Card>
        <CardContent>{list}</CardContent>
      </Card>
    </section>
  );
}
