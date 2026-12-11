"use client";

/* Inline preview-run result (F-138).
 *
 * Renders `plan --json` compactly: the autonomy flag the planner saw plus the
 * rows it would take. No dialog, no popup — the block sits under the banner.
 */

import { Badge, Icon } from "@/components/console/primitives";
import { S } from "@/components/console/strings";
import type { PreviewSummary } from "./preview";
import { FeatureLink } from "./FeatureLink";

export function PreviewResult({
  summary,
  onSelectFeature,
}: {
  summary: PreviewSummary;
  onSelectFeature?: (feature: string) => void;
}) {
  const t = S.agentLoop.actions;
  const enabledLabel =
    summary.enabled === null
      ? S.agentLoop.status.unknown
      : summary.enabled
        ? S.agentLoop.autonomy.on
        : S.agentLoop.autonomy.off;

  return (
    <div
      className="c-stack c-stack--sm"
      style={{
        border: "1px solid var(--c-border)",
        borderRadius: 10,
        background: "var(--c-muted-bg)",
        padding: 12,
        gap: 6,
      }}
      role="status"
    >
      <div className="c-row" style={{ gap: 6 }}>
        <Icon name="route" />
        <span style={{ fontWeight: 600 }}>{t.previewTitle}</span>
        <Badge variant={summary.enabled ? "default" : "secondary"}>
          {S.agentLoop.autonomy.label}: {enabledLabel}
        </Badge>
        <Badge variant="outline">{t.previewRows.replace("{count}", String(summary.rows.length))}</Badge>
      </div>

      {summary.raw ? (
        <p className="c-small c-muted c-break" style={{ margin: 0 }}>
          {summary.raw}
        </p>
      ) : null}

      {summary.rows.length === 0 ? (
        <p className="c-small c-muted" style={{ margin: 0 }}>
          {t.previewEmpty}
        </p>
      ) : (
        <ul className="c-list">
          {summary.rows.map((row) => (
            <li key={row.feature}>
              <FeatureLink feature={row.feature} onSelect={onSelectFeature} />
              {row.priority ? <Badge variant="outline">{row.priority}</Badge> : null}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
