"use client";

/* Lane cards (F-138). */

import { Badge, Card, CardContent, CardHeader, CardTitle, Icon } from "@/components/console/primitives";
import { S } from "@/components/console/strings";
import { formatDateTime } from "@/lib/console-format";
import type { AgentLane } from "@/lib/agent-loop";
import { LANE_ICONS, laneLabel, resultLabel, resultVariant, statusLabel } from "./labels";

function LaneCard({ lane }: { lane: AgentLane }) {
  const t = S.agentLoop;
  const lastAt = formatDateTime(lane.lastAt ?? undefined);
  const active = lane.status === "running";

  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <Icon name={LANE_ICONS[lane.lane] ?? "activity"} />
          {laneLabel(lane.lane)}
        </CardTitle>
        <Badge variant={resultVariant(lane.lastResult)}>{resultLabel(lane.lastResult)}</Badge>
      </CardHeader>
      <CardContent className="c-stack c-stack--sm">
        <div className="c-row">
          <span className={`c-dot${active ? " c-dot--on" : ""}`} aria-hidden="true" />
          <span style={{ fontWeight: 500 }}>{statusLabel(lane.status)}</span>
          {lane.stale && lane.status !== "running" ? <Badge variant="outline">{t.stale}</Badge> : null}
        </div>
        <p className="c-muted" style={{ margin: 0 }}>
          {lane.detail ?? t.never}
        </p>
        <p className="c-small c-muted" style={{ margin: 0 }}>
          {lastAt ? t.lastSeen.replace("{time}", lastAt) : t.never}
        </p>
      </CardContent>
    </Card>
  );
}

export function LanesSection({ lanes }: { lanes: AgentLane[] }) {
  return (
    <section className="c-stack c-stack--sm" aria-labelledby="agent-loop-lanes">
      <h2 id="agent-loop-lanes" style={{ margin: 0, fontSize: 17, fontWeight: 600 }}>
        {S.agentLoop.lanesTitle}
      </h2>
      <div className="c-grid c-grid--3">
        {lanes.map((lane) => (
          <LaneCard key={lane.lane} lane={lane} />
        ))}
      </div>
    </section>
  );
}
