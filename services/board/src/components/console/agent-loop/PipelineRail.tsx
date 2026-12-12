"use client";

/* Factory pipeline rail (F-168).
 *
 * One stepper across the six stations — Intake → Design → Implement → Verify
 * → Land → Deploy — showing each station's live count, highlighting a station
 * with a running item, and scrolling the matching station card into view on
 * click (`#factory-station-<key>` anchors live on the station cards).
 */

import { S } from "@/components/console/strings";
import type { FactoryStation } from "@/lib/agent-loop-factory";
import { factoryStationLabel } from "./labels";

export function stationAnchorId(key: FactoryStation["key"]): string {
  return `factory-station-${key}`;
}

function scrollToStation(key: FactoryStation["key"]) {
  document.getElementById(stationAnchorId(key))?.scrollIntoView({ behavior: "smooth", block: "start" });
}

export function PipelineRail({ stations }: { stations: FactoryStation[] }) {
  const t = S.agentLoop;
  return (
    <nav aria-label={t.pipeline.label}>
      <ol className="c-pipeline">
        {stations.map((station, index) => {
          const running = station.items.some((item) => item.running);
          const label = factoryStationLabel(station.key);
          return (
            <li key={station.key} className="c-pipeline-item">
              {index > 0 ? (
                <span className="c-pipeline-arrow" aria-hidden="true">
                  →
                </span>
              ) : null}
              <button
                type="button"
                className={`c-pipeline-step${running ? " c-pipeline-step--running" : ""}`}
                title={t.pipeline.goToStation.replace("{station}", label)}
                aria-current={running ? "true" : undefined}
                onClick={() => scrollToStation(station.key)}
              >
                {label}
                <span className="c-pipeline-count">{station.items.length}</span>
              </button>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
