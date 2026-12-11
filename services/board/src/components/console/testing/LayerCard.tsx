"use client";

import { Badge, Card, CardContent, CardHeader, CardTitle, Icon } from "@/components/console/primitives";
import { S } from "@/components/console/strings";
import { formatDateTime, formatDuration } from "@/lib/console-format";
import type { TestingLayer, TestingLayerKey } from "@/lib/testing-health";

const LAYER_ICONS: Record<TestingLayerKey, string> = {
  "static-unit": "flask",
  api: "server",
  routes: "route",
  "web-e2e": "globe",
  "device-e2e": "smartphone",
};

const LAYER_LABELS: Record<TestingLayerKey, string> = {
  "static-unit": S.testingHealth.labels.staticUnit,
  api: S.testingHealth.labels.api,
  routes: S.testingHealth.labels.routes,
  "web-e2e": S.testingHealth.labels.webE2e,
  "device-e2e": S.testingHealth.labels.deviceE2e,
};

const VERDICT_LABELS: Record<TestingLayer["last"]["verdict"], string> = {
  pass: S.testingHealth.verdicts.pass,
  fail: S.testingHealth.verdicts.fail,
  unknown: S.testingHealth.verdicts.unknown,
};

export function LayerCard({ layer }: { layer: TestingLayer }) {
  const t = S.testingHealth;
  const verdict = layer.last.verdict;
  const verdictVariant = verdict === "fail" ? "destructive" : verdict === "pass" ? "default" : "secondary";
  const recordedAt = formatDateTime(layer.last.recordedAt);
  const duration = formatDuration(layer.last.durationMs);
  const runningStarted = formatDateTime(layer.running.startedAt);

  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <Icon name={LAYER_ICONS[layer.layer] ?? "flask"} />
          {LAYER_LABELS[layer.layer]}
        </CardTitle>
        <Badge variant={verdictVariant}>{VERDICT_LABELS[verdict]}</Badge>
      </CardHeader>
      <CardContent className="c-stack c-stack--sm">
        <div className="c-row">
          <span className={`c-dot${layer.running.active ? " c-dot--on" : ""}`} aria-hidden="true" />
          <span style={{ fontWeight: 500 }}>{layer.running.active ? t.running : t.inactive}</span>
          {runningStarted ? <span className="c-muted c-small">{t.startedAt.replace("{time}", runningStarted)}</span> : null}
        </div>

        <div className="c-row c-muted c-small" style={{ columnGap: 16 }}>
          <span>{t.lastState}</span>
          {recordedAt ? <span>{t.recorded.replace("{time}", recordedAt)}</span> : <span>{t.notObserved}</span>}
          {duration ? <span>{duration}</span> : null}
        </div>

        {layer.last.failures.length > 0 ? (
          <details className="c-details" style={{ background: "var(--c-muted-bg)" }}>
            <summary style={{ padding: "8px 10px" }}>
              {t.failures.replace("{count}", String(layer.last.failures.length))}
            </summary>
            <div style={{ padding: "4px 12px 10px", borderTop: "1px solid var(--c-border)" }}>
              <ul className="c-list">
                {layer.last.failures.map((failure, index) => (
                  <li key={`${failure.signature}-${index}`} style={{ display: "block" }}>
                    <p style={{ margin: 0, fontWeight: 500 }}>{failure.name}</p>
                    {failure.signature ? (
                      <p className="c-small c-muted" style={{ margin: 0 }}>
                        {t.signature.replace("{signature}", failure.signature)}
                      </p>
                    ) : null}
                    {failure.reason ? (
                      <p className="c-small c-muted c-break" style={{ margin: 0, whiteSpace: "pre-wrap" }}>
                        {failure.reason}
                      </p>
                    ) : null}
                  </li>
                ))}
              </ul>
            </div>
          </details>
        ) : null}
      </CardContent>
    </Card>
  );
}
