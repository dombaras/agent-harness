"use client";

/* Timeline + queue cards (F-138).
 *
 * Queue feature ids link back to their board row through `onSelectFeature`.
 */

import { Badge, Card, CardContent } from "@/components/console/primitives";
import { S } from "@/components/console/strings";
import { formatDateTime } from "@/lib/console-format";
import type { QueueItem, TimelineEntry } from "@/lib/agent-loop";
import { FeatureLink } from "./FeatureLink";
import { laneLabel, resultLabel, resultVariant } from "./labels";

function TimelineRow({ entry }: { entry: TimelineEntry }) {
  const time = formatDateTime(entry.at, "en-US", { timeStyle: "short" });
  return (
    <li>
      <span className="c-small c-muted" style={{ width: 96, flexShrink: 0 }}>
        {time ?? entry.at}
      </span>
      <span style={{ fontWeight: 500 }}>{laneLabel(entry.lane)}</span>
      <span className="c-break" style={{ flex: 1, minWidth: 0 }}>
        {entry.summary}
      </span>
      <Badge variant={resultVariant(entry.result)}>{resultLabel(entry.result)}</Badge>
    </li>
  );
}

function QueueRow({ item, onSelectFeature }: { item: QueueItem; onSelectFeature?: (feature: string) => void }) {
  const t = S.agentLoop;
  return (
    <li>
      <span className="c-small c-muted" style={{ width: 28, flexShrink: 0 }}>
        {item.order}
      </span>
      <FeatureLink feature={item.feature} onSelect={onSelectFeature} />
      <Badge variant="secondary">{item.phase}</Badge>
      <Badge variant="outline">{item.priority}</Badge>
      {item.next ? <Badge variant="default">{t.nextUp}</Badge> : null}
      {item.blocker ? (
        <span className="c-small" style={{ color: "var(--c-danger)" }}>
          {t.blocked}: {item.blocker}
        </span>
      ) : null}
      {item.next ? null : <span className="c-ms-auto c-small c-muted">{item.state}</span>}
    </li>
  );
}

export function TimelineCard({ timeline }: { timeline: TimelineEntry[] }) {
  const t = S.agentLoop;
  return (
    <section className="c-stack c-stack--sm" aria-labelledby="agent-loop-timeline">
      <h2 id="agent-loop-timeline" style={{ margin: 0, fontSize: 17, fontWeight: 600 }}>
        {t.timelineTitle}
      </h2>
      <Card>
        <CardContent>
          {timeline.length === 0 ? (
            <p className="c-small c-muted" style={{ margin: 0 }}>
              {t.timelineEmpty}
            </p>
          ) : (
            <ul className="c-list">
              {timeline.map((entry, index) => (
                <TimelineRow key={`${entry.at}-${index}`} entry={entry} />
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </section>
  );
}

export function QueueCard({
  queue,
  onSelectFeature,
}: {
  queue: QueueItem[];
  onSelectFeature?: (feature: string) => void;
}) {
  const t = S.agentLoop;
  return (
    <section className="c-stack c-stack--sm" aria-labelledby="agent-loop-queue">
      <h2 id="agent-loop-queue" style={{ margin: 0, fontSize: 17, fontWeight: 600 }}>
        {t.queueTitle}
      </h2>
      <Card>
        <CardContent>
          {queue.length === 0 ? (
            <p className="c-small c-muted" style={{ margin: 0 }}>
              {t.queueEmpty}
            </p>
          ) : (
            <ul className="c-list">
              {queue.map((item) => (
                <QueueRow key={item.id} item={item} onSelectFeature={onSelectFeature} />
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </section>
  );
}
