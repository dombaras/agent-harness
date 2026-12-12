"use client";

/* Factory station card + item rows (F-138).
 *
 * One card per non-intake station: the journal's in-flight features with their
 * phase, elapsed time, worker and recorded reason. Feature ids link back to the
 * board row.
 */

import { Badge, Card, CardContent, CardHeader, CardTitle } from "@/components/console/primitives";
import { S } from "@/components/console/strings";
import { formatElapsed } from "@/lib/console-format";
import type { FactoryItem, FactoryOrigin, FactoryStation } from "@/lib/agent-loop-factory";
import { FeatureLink } from "./FeatureLink";
import { factoryPhaseLabel, factoryStationLabel, originLabel } from "./labels";
import { stationAnchorId } from "./PipelineRail";

/** Lineage badge for heal/feedback products entering at Intake (F-168).
 *  Board-native work carries no badge; the heal id rides along when known. */
export function OriginBadge({ origin, healId }: { origin?: FactoryOrigin | null; healId?: string | null }) {
  if (!origin || origin === "board") return null;
  return (
    <>
      <Badge variant="outline">{originLabel(origin)}</Badge>
      {healId ? (
        <span className="c-mono c-small c-muted" title={healId}>
          {healId}
        </span>
      ) : null}
    </>
  );
}

export function FactoryItemRow({
  item,
  onSelectFeature,
}: {
  item: FactoryItem;
  onSelectFeature?: (feature: string) => void;
}) {
  const t = S.agentLoop;
  const elapsed = item.elapsedMs === null ? t.factory.elapsedUnknown : formatElapsed(item.elapsedMs);

  return (
    <li style={{ display: "block", paddingBottom: 8 }}>
      <div className="c-row">
        <FeatureLink feature={item.feature} onSelect={onSelectFeature} />
        <Badge variant={item.running ? "default" : "secondary"}>
          {item.running ? t.factory.running : t.factory.queued}
        </Badge>
        <Badge variant="outline">{factoryPhaseLabel(item.phase)}</Badge>
        <OriginBadge origin={item.origin} healId={item.healId} />
        <span className="c-ms-auto c-small c-muted">{t.factory.elapsed.replace("{duration}", elapsed)}</span>
      </div>
      {item.worker ? (
        <p className="c-small c-muted" style={{ margin: 0 }}>
          {t.factory.worker.replace("{worker}", item.worker)}
        </p>
      ) : null}
      {item.reason ? (
        <p className="c-small c-muted" style={{ margin: 0 }}>
          {t.factory.reason.replace("{reason}", item.reason)}
        </p>
      ) : null}
    </li>
  );
}

export function FactoryStationCard({
  station,
  onSelectFeature,
}: {
  station: FactoryStation;
  onSelectFeature?: (feature: string) => void;
}) {
  const t = S.agentLoop;
  return (
    <div id={stationAnchorId(station.key)} className="c-station-anchor">
      <Card>
        <CardHeader>
          <CardTitle>{factoryStationLabel(station.key)}</CardTitle>
          <Badge variant="secondary">{station.items.length}</Badge>
        </CardHeader>
        <CardContent>
          {station.items.length === 0 ? (
            <p className="c-muted" style={{ margin: 0 }}>
              {t.factory.stationEmpty}
            </p>
          ) : (
            <ul className="c-list c-station-scroll">
              {station.items.map((item, index) => (
                <FactoryItemRow
                  key={`${item.feature}-${item.phase}-${index}`}
                  item={item}
                  onSelectFeature={onSelectFeature}
                />
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
