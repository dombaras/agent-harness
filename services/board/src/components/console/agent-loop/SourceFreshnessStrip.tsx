"use client";

/* 6-pill Heal Source Freshness Strip (nightly, gate, doctor, drift, ci, uat) (F-173). */

import { Badge } from "@/components/console/primitives";
import { S } from "@/components/console/strings";
import type { HealSourceFreshness } from "@/lib/agent-loop";
import { formatDateTime } from "@/lib/console-format";
import { formatRelativeAge, healSourceLabel, healSourceStatusLabel, healSourceTone } from "./labels";

function dotClassFor(status: HealSourceFreshness["status"]): string {
  if (status === "fresh") return "c-dot c-dot--on";
  if (status === "stale") return "c-dot c-dot--warn";
  if (status === "invalid") return "c-dot c-dot--danger";
  return "c-dot";
}

export function SourceFreshnessStrip({ sources }: { sources: HealSourceFreshness[] }) {
  if (sources.length === 0) return null;

  return (
    <section className="c-source-strip" aria-label={S.agentLoop.heal.sourcesTitle}>
      {sources.map((src) => {
        const tone = healSourceTone(src.status);
        const ageText = formatRelativeAge(src.ageMs);
        const ts = formatDateTime(src.lastSignalAt ?? src.updatedAt);
        const tooltip = [
          `${healSourceLabel(src.source)}: ${healSourceStatusLabel(src.status)}`,
          src.artifact ? `Artifact: ${src.artifact}` : null,
          ts ? `Signal: ${ts}` : null,
          src.error ? `Error: ${src.error}` : null,
        ]
          .filter(Boolean)
          .join("\n");

        return (
          <div key={src.source} className="c-source-pill" title={tooltip}>
            <div className="c-source-pill-top">
              <span className="c-source-name">
                <span className={dotClassFor(src.status)} aria-hidden="true" />
                <span>{healSourceLabel(src.source)}</span>
              </span>
              <Badge variant="outline" className={`c-tone-${tone}`}>
                {healSourceStatusLabel(src.status)}
              </Badge>
            </div>
            <span className="c-source-age">{src.error ? src.error : ageText}</span>
          </div>
        );
      })}
    </section>
  );
}
