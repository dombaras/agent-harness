"use client";

/* Factory section (F-138).
 *
 * Composes the attention list, the six station cards (Intake first), the
 * intake queue with its take buttons, and the seven-day health card.
 */

import { Icon } from "@/components/console/primitives";
import { S } from "@/components/console/strings";
import { formatDateTime } from "@/lib/console-format";
import type { FactoryView } from "@/lib/agent-loop-factory";
import { AttentionList } from "./AttentionList";
import { FactoryHealthCard } from "./FactoryHealthCard";
import { FactoryStationCard } from "./FactoryStationCard";
import { IntakeStationCard } from "./IntakeStationCard";
import { PipelineRail } from "./PipelineRail";
import type { FeatureActions } from "./types";

export function FactorySection({ factory, actions }: { factory: FactoryView; actions: FeatureActions }) {
  const t = S.agentLoop;
  const refreshed = formatDateTime(factory.refreshedAt, "en-US", { timeStyle: "short" });

  return (
    <section className="c-stack c-stack--sm" aria-labelledby="agent-loop-factory">
      <div className="c-spread">
        <div>
          <h2 id="agent-loop-factory" className="c-row" style={{ margin: 0, fontSize: 17, fontWeight: 600 }}>
            <Icon name="factory" />
            {t.factory.title}
          </h2>
          <p className="c-small c-muted" style={{ margin: "2px 0 0" }}>
            {t.factory.subtitle}
          </p>
        </div>
        <p className="c-small c-muted" style={{ margin: 0 }}>
          {t.factory.refreshedAt.replace("{time}", refreshed ?? "")}
        </p>
      </div>

      {factory.attention.length > 0 ? <AttentionList attention={factory.attention} actions={actions} /> : null}

      <PipelineRail stations={factory.stations} />

      {factory.empty ? (
        <p className="c-small c-muted" style={{ margin: 0 }}>
          {t.factory.empty}
        </p>
      ) : null}

      <div className="c-grid c-grid--3">
        {factory.stations.map((station) =>
          station.key === "intake" ? (
            <IntakeStationCard key={station.key} intake={factory.intake} station={station} actions={actions} />
          ) : (
            <FactoryStationCard key={station.key} station={station} onSelectFeature={actions.onSelectFeature} />
          ),
        )}
      </div>

      <FactoryHealthCard health={factory.health} />
    </section>
  );
}
