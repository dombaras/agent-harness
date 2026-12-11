"use client";

/* Verdict + refresh card (F-138). */

import { Badge, Button, Card, CardContent, Icon } from "@/components/console/primitives";
import { S } from "@/components/console/strings";
import { formatDateTime } from "@/lib/console-format";
import type { AgentLoopResponse } from "@/lib/agent-loop";

export function VerdictCard({
  data,
  refreshing,
  onRefresh,
}: {
  data: AgentLoopResponse;
  refreshing: boolean;
  onRefresh: () => void;
}) {
  const t = S.agentLoop;
  const overall = data.verdict.overall;
  const overallVariant = overall === "healthy" ? "default" : overall === "attention" ? "destructive" : "secondary";

  return (
    <Card>
      <CardContent className="c-spread">
        <div>
          <p className="c-small c-muted" style={{ margin: 0 }}>
            {t.verdict.label}
          </p>
          <div className="c-row" style={{ gap: 6 }}>
            <Icon name="check-circle" />
            <Badge variant={overallVariant}>
              {overall === "healthy" ? t.verdict.healthy : overall === "attention" ? t.verdict.attention : t.verdict.unknown}
            </Badge>
          </div>
          <p className="c-small c-muted" style={{ margin: 0 }}>
            {data.verdict.reason}
          </p>
        </div>
        <div>
          <p className="c-small c-muted" style={{ margin: 0 }}>
            {t.verdict.activity}
          </p>
          <p style={{ margin: 0, fontWeight: 500 }}>
            {data.verdict.currentActivity === "idle"
              ? t.verdict.idle
              : data.verdict.currentActivity === "unknown"
                ? t.verdict.unknownActivity
                : data.verdict.currentActivity}
          </p>
        </div>
        <div className="c-row" style={{ gap: 12 }}>
          <p className="c-small c-muted" style={{ margin: 0 }}>
            {t.lastUpdated.replace("{time}", formatDateTime(data.generatedAt, "en-US", { timeStyle: "short" }) ?? "")}
          </p>
          <Button variant="outline" size="sm" onClick={onRefresh} disabled={refreshing}>
            <Icon name="refresh" className={refreshing ? "c-spin" : undefined} />
            {t.refresh}
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
