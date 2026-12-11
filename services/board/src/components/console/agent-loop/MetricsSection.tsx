"use client";

/* Metric cards (F-138). */

import { Badge, Card, CardContent } from "@/components/console/primitives";
import { S } from "@/components/console/strings";
import { formatDateTime } from "@/lib/console-format";
import type { AgentMetric } from "@/lib/agent-loop";

function MetricCard({ metric }: { metric: AgentMetric }) {
  const t = S.agentLoop;
  const observed = formatDateTime(metric.observedAt ?? undefined);
  const known = typeof metric.value === "number";
  return (
    <Card>
      <CardContent className="c-stack c-stack--sm">
        <div className="c-spread">
          <p className="c-small c-muted" style={{ margin: 0 }}>
            {metric.key}
          </p>
          {metric.partial ? <Badge variant="secondary">{t.metricPartial}</Badge> : null}
        </div>
        <p style={{ margin: 0, fontSize: 22, fontWeight: 700 }}>
          {known ? `${metric.value} ${metric.unit}` : t.metricUnknown}
        </p>
        <p className="c-small c-muted" style={{ margin: 0 }}>
          {t.metricSource.replace("{source}", metric.source)}
          {observed ? ` · ${observed}` : ""}
        </p>
      </CardContent>
    </Card>
  );
}

export function MetricsSection({ metrics }: { metrics: AgentMetric[] }) {
  const t = S.agentLoop;
  return (
    <section className="c-stack c-stack--sm" aria-labelledby="agent-loop-metrics">
      <h2 id="agent-loop-metrics" style={{ margin: 0, fontSize: 17, fontWeight: 600 }}>
        {t.metricsTitle}
      </h2>
      {metrics.length === 0 ? (
        <p className="c-small c-muted" style={{ margin: 0 }}>
          {t.metricUnknown}
        </p>
      ) : (
        <div className="c-grid c-grid--3">
          {metrics.map((metric) => (
            <MetricCard key={metric.key} metric={metric} />
          ))}
        </div>
      )}
    </section>
  );
}
