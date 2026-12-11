"use client";

/* Factory health card (F-138).
 *
 * Seven-day throughput/cycle/retry/failure counts plus attributed cost. Every
 * unavailable number renders as "Unavailable" — never as zero.
 */

import { Badge, Card, CardContent, CardHeader, CardTitle } from "@/components/console/primitives";
import { S } from "@/components/console/strings";
import { formatCostAmount, formatElapsed } from "@/lib/console-format";
import type { FactoryHealth } from "@/lib/agent-loop-factory";

export function FactoryHealthCard({ health }: { health: FactoryHealth }) {
  const t = S.agentLoop.factory.health;
  const unavailable = t.unavailable;
  const stats = [
    {
      key: "throughput",
      label: t.throughput,
      value: health.throughput === null ? unavailable : String(health.throughput),
    },
    {
      key: "medianCycle",
      label: t.medianCycle,
      value: health.medianCycleMs === null ? unavailable : formatElapsed(health.medianCycleMs),
    },
    { key: "retries", label: t.retries, value: health.retries === null ? unavailable : String(health.retries) },
    { key: "failures", label: t.failures, value: health.failures === null ? unavailable : String(health.failures) },
    {
      key: "sampleSize",
      label: t.sampleSize,
      value: health.sampleSize === null ? unavailable : String(health.sampleSize),
    },
  ];
  const costAmount =
    health.cost.status === "available" && typeof health.cost.amount === "number"
      ? formatCostAmount(health.cost.amount, health.cost.currency ?? "USD")
      : null;

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t.title}</CardTitle>
      </CardHeader>
      <CardContent className="c-stack c-stack--sm">
        <dl className="c-grid c-grid--5" style={{ margin: 0 }}>
          {stats.map((stat) => (
            <div key={stat.key}>
              <dt className="c-small c-muted">{stat.label}</dt>
              <dd style={{ margin: 0, fontWeight: 500 }}>{stat.value}</dd>
            </div>
          ))}
        </dl>
        <div style={{ borderTop: "1px solid var(--c-border)", paddingTop: 10 }}>
          <div className="c-row">
            <span className="c-small c-muted">{t.cost}</span>
            {costAmount !== null ? (
              <span style={{ fontWeight: 500 }}>{costAmount}</span>
            ) : (
              <Badge variant="secondary">{unavailable}</Badge>
            )}
          </div>
          {costAmount !== null ? (
            <p className="c-small c-muted" style={{ margin: "4px 0 0" }}>
              {t.costCoverage
                .replace("{count}", String(health.cost.coverage.attributedFeatures))
                .replace("{note}", health.cost.coverage.note)}
            </p>
          ) : null}
        </div>
      </CardContent>
    </Card>
  );
}
