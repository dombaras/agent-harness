"use client";

/* HHI & SLO Scorecard card for Heal Loop (F-173).
 *
 * Surfaces the Harness Health Index, trend, window/sample counts, top burn
 * driver, and per-metric SLO rows — always showing `—` for missing numbers,
 * never fabricating zero, with fallback to raw `AgentMetric[]` when no report
 * is present yet.
 */

import { Badge, Card, CardContent, CardHeader, CardTitle, Icon } from "@/components/console/primitives";
import { S } from "@/components/console/strings";
import type { AgentMetric, HealScorecard } from "@/lib/agent-loop";
import { formatDateTime } from "@/lib/console-format";

function formatNumber(value: number | null, unit: string): string {
  if (value === null || !Number.isFinite(value)) return "—";
  const rounded = Number.isInteger(value) ? String(value) : value.toFixed(2).replace(/\.?0+$/, "");
  return unit ? `${rounded} ${unit}` : rounded;
}

function formatDelta(delta: number | null, unit: string): string {
  if (delta === null || !Number.isFinite(delta)) return "—";
  const sign = delta > 0 ? "+" : "";
  const rounded = Number.isInteger(delta) ? String(delta) : delta.toFixed(2).replace(/\.?0+$/, "");
  return unit ? `${sign}${rounded} ${unit}` : `${sign}${rounded}`;
}

function hhiToneClass(hhi: number | null, safetyViolation: boolean): string {
  if (safetyViolation) return "c-tone-danger";
  if (hhi === null) return "c-tone-neutral";
  if (hhi >= 80) return "c-tone-ok";
  if (hhi >= 60) return "c-tone-amber";
  return "c-tone-danger";
}

export function HealScorecardCard({
  scorecard,
  metrics,
}: {
  scorecard: HealScorecard | null | undefined;
  metrics: AgentMetric[];
}) {
  const t = S.agentLoop.heal.scorecard;

  if (!scorecard) {
    return (
      <Card>
        <CardHeader>
          <CardTitle>
            <Icon name="activity" />
            {t.title}
          </CardTitle>
          <Badge variant="secondary">{S.agentLoop.metricUnknown}</Badge>
        </CardHeader>
        <CardContent className="c-stack c-stack--sm">
          <p className="c-small c-muted" style={{ margin: 0 }}>
            {t.unavailable}
          </p>
          {metrics.length > 0 ? (
            <div className="c-grid c-grid--3">
              {metrics.map((metric) => (
                <div key={metric.key} className="c-kv-item">
                  <dt>{metric.key}</dt>
                  <dd>
                    {typeof metric.value === "number"
                      ? `${metric.value} ${metric.unit}`
                      : S.agentLoop.metricUnknown}
                  </dd>
                </div>
              ))}
            </div>
          ) : null}
        </CardContent>
      </Card>
    );
  }

  const hhiDisplay = scorecard.hhi !== null ? String(Math.round(scorecard.hhi * 10) / 10) : "—";
  const trendDisplay =
    scorecard.trend !== null
      ? `${scorecard.trend > 0 ? "+" : ""}${Math.round(scorecard.trend * 10) / 10}`
      : null;
  const generatedAt = formatDateTime(scorecard.generatedAt);

  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <Icon name="activity" />
          {t.title}
        </CardTitle>
        <div className="c-row" style={{ gap: 6 }}>
          <Badge variant="outline">
            {t.observed
              .replace("{observed}", String(scorecard.observedCount))
              .replace("{total}", String(scorecard.totalCount))}
          </Badge>
          {generatedAt ? <span className="c-small c-muted c-tabular">{generatedAt}</span> : null}
        </div>
      </CardHeader>

      <CardContent className="c-stack">
        <div className="c-scorecard-hero">
          <div className="c-row" style={{ gap: 10 }}>
            <span className="c-hhi-figure">{hhiDisplay}</span>
            <div className="c-stack c-stack--sm" style={{ gap: 4 }}>
              <Badge variant="outline" className={hhiToneClass(scorecard.hhi, scorecard.safetyViolation)}>
                {t.hhi}
              </Badge>
              {trendDisplay ? (
                <span className="c-small c-muted c-tabular">
                  {t.trend}: {trendDisplay}
                </span>
              ) : null}
            </div>
          </div>

          <div className="c-row" style={{ gap: 6 }}>
            {scorecard.windowDays !== null ? (
              <Badge variant="secondary">
                {t.window.replace("{days}", String(scorecard.windowDays))}
              </Badge>
            ) : null}
            {scorecard.sampleCount !== null ? (
              <Badge variant="secondary">
                {t.samples.replace("{count}", String(scorecard.sampleCount))}
              </Badge>
            ) : null}
            {scorecard.safetyViolation ? (
              <Badge variant="destructive">{t.safetyViolation}</Badge>
            ) : null}
          </div>

          {scorecard.topDriver ? (
            <div className="c-alert c-alert--amber c-ms-auto" style={{ paddingBlock: 6, paddingInline: 10 }}>
              <Icon name="alert" />
              <div className="c-small">
                <strong>{t.topDriver}:</strong> {scorecard.topDriver.label} (
                {scorecard.topDriver.infinite
                  ? t.infiniteBurn
                  : scorecard.topDriver.burn !== null
                    ? t.burnShare.replace("{value}", String(scorecard.topDriver.burn))
                    : "—"}
                )
              </div>
            </div>
          ) : null}
        </div>

        {scorecard.rows.length > 0 ? (
          <div className="c-table-wrap">
            <table className="c-scorecard-table">
              <thead>
                <tr>
                  <th>{t.metric}</th>
                  <th>{t.value}</th>
                  <th>{t.target}</th>
                  <th>{t.delta}</th>
                  <th>{t.source}</th>
                </tr>
              </thead>
              <tbody>
                {scorecard.rows.map((row) => (
                  <tr key={row.id}>
                    <td style={{ fontWeight: 500 }}>{row.label}</td>
                    <td>{formatNumber(row.value, row.unit)}</td>
                    <td className="c-muted">{formatNumber(row.target, row.unit)}</td>
                    <td className="c-muted">{formatDelta(row.delta, row.unit)}</td>
                    <td className="c-muted c-mono">{row.source || "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}
