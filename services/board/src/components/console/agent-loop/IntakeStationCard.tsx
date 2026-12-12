"use client";

/* Intake station (F-138).
 *
 * The board is the factory's front door: eligible rows wait here with their
 * kind, priority and task text, and an operator takes one into the factory with
 * a per-row busy state. Journal items already sitting at intake are listed
 * after the board rows without duplicating a feature.
 */

import { Badge, Button, Card, CardContent, CardHeader, CardTitle, Icon } from "@/components/console/primitives";
import { S } from "@/components/console/strings";
import type { FactoryIntake, FactoryStation } from "@/lib/agent-loop-factory";
import { actionKey } from "./actions";
import { FactoryItemRow, OriginBadge } from "./FactoryStationCard";
import { FeatureLink } from "./FeatureLink";
import { factoryStationLabel, intakeKindLabel, rowOrigin } from "./labels";
import { stationAnchorId } from "./PipelineRail";
import type { FeatureActions } from "./types";

export function IntakeStationCard({
  intake,
  station,
  actions,
}: {
  intake: FactoryIntake;
  station: FactoryStation | undefined;
  actions: FeatureActions;
}) {
  const t = S.agentLoop;
  const listed = new Set(intake.rows.map((row) => row.id));
  const extraItems = (station?.items ?? []).filter((item) => !listed.has(item.feature));
  const total = intake.rows.length + extraItems.length;

  return (
    <div id={stationAnchorId("intake")} className="c-station-anchor">
      <Card>
        <CardHeader>
          <CardTitle>{factoryStationLabel("intake")}</CardTitle>
          <Badge variant="secondary">{total}</Badge>
        </CardHeader>
        <CardContent className="c-stack c-stack--sm">
          {!intake.available ? (
            <p className="c-muted" style={{ margin: 0 }}>
              {t.factory.intakeUnavailable.replace("{note}", intake.note)}
            </p>
          ) : null}

          {intake.available && total === 0 ? (
            <p className="c-muted" style={{ margin: 0 }}>
              {t.intake.empty}
            </p>
          ) : null}

          {intake.rows.length > 0 ? (
            <ul className="c-list c-station-scroll">
              {intake.rows.map((row) => {
                const busy = actions.busyKey === actionKey("orchestrator-take", row.id);
                const rowProvenance = rowOrigin(row);
                return (
                  <li key={row.id} style={{ display: "block" }}>
                    <div className="c-row">
                      <FeatureLink feature={row.id} onSelect={actions.onSelectFeature} />
                      <Badge variant="secondary">{intakeKindLabel(row.kind)}</Badge>
                      <Badge variant="outline">{t.intake.priority.replace("{priority}", row.priority)}</Badge>
                      <OriginBadge origin={rowProvenance.origin} healId={rowProvenance.healId} />
                      {actions.gate.available ? (
                        <Button
                          size="sm"
                          className="c-ms-auto"
                          disabled={busy}
                          onClick={() => actions.onAction("orchestrator-take", row.id)}
                        >
                          <Icon name="factory" />
                          {busy ? t.intake.taking : t.intake.take}
                        </Button>
                      ) : null}
                    </div>
                    <p className="c-small c-muted c-break" style={{ margin: "2px 0 0" }}>
                      {row.task || t.intake.taskFallback}
                    </p>
                    {!actions.gate.available && actions.gate.reason ? (
                      <p className="c-small c-muted" style={{ margin: "2px 0 0" }}>
                        {t.controlsUnavailable.replace("{reason}", actions.gate.reason)}
                      </p>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          ) : null}

          {extraItems.length > 0 ? (
            <ul className="c-list">
              {extraItems.map((item, index) => (
                <FactoryItemRow
                  key={`${item.feature}-${item.phase}-${index}`}
                  item={item}
                  onSelectFeature={actions.onSelectFeature}
                />
              ))}
            </ul>
          ) : null}
        </CardContent>
      </Card>
    </div>
  );
}
