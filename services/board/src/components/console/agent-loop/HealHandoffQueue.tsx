"use client";

/* Dev-Loop Handoff Queue inside Heal Loop (F-173).
 *
 * Bridges Heal Loop -> Dev Loop: shows product fixes awaiting board promotion,
 * ready to be taken in 1 click ("Send to Dev loop"), or already active in Dev
 * Loop with a live station pill + 1-click "Inspect in Dev loop" jump link.
 */

import { Badge, Button, Card, CardContent, CardHeader, CardTitle, Icon } from "@/components/console/primitives";
import { S } from "@/components/console/strings";
import type { HealItemView } from "@/lib/agent-loop";
import { formatElapsed } from "@/lib/console-format";
import { actionKey } from "./actions";
import { FeatureLink } from "./FeatureLink";
import { riskTone, severityTone } from "./labels";
import type { FeatureActions } from "./types";

export function HealHandoffQueue({
  items,
  actions,
  onInspectHeal,
  onInspectInDev,
}: {
  items: HealItemView[];
  actions: FeatureActions;
  onInspectHeal: (item: HealItemView) => void;
  onInspectInDev?: (feature: string) => void;
}) {
  const t = S.agentLoop.heal;

  return (
    <Card>
      <CardHeader>
        <div>
          <CardTitle>
            <Icon name="arrow-right" />
            {t.handoffTitle}
          </CardTitle>
          <p className="c-small c-muted" style={{ margin: "2px 0 0" }}>
            {t.handoffSubtitle}
          </p>
        </div>
        <Badge variant={items.length > 0 ? "default" : "secondary"}>{items.length}</Badge>
      </CardHeader>

      <CardContent>
        {items.length === 0 ? (
          <p className="c-small c-muted" style={{ margin: 0 }}>
            {t.handoffEmpty}
          </p>
        ) : (
          <div>
            {items.map((item) => {
              const boardId = item.boardFeature ?? item.boardRow;
              const busy = item.boardFeature
                ? actions.busyKey === actionKey("orchestrator-take", item.boardFeature)
                : false;
              const snippet = item.errorSnippet || item.errorLine;

              return (
                <div key={item.id} className="c-handoff-row">
                  <div className="c-handoff-main">
                    <div className="c-row" style={{ gap: 6 }}>
                      {item.severity ? (
                        <Badge variant="outline" className={`c-tone-${severityTone(item.severity)}`}>
                          {item.severity}
                        </Badge>
                      ) : null}
                      {item.risk ? (
                        <Badge variant="outline" className={`c-tone-${riskTone(item.risk)}`}>
                          {item.risk}
                        </Badge>
                      ) : null}
                      {item.source ? <Badge variant="outline">{item.source}</Badge> : null}
                      {item.occurrences !== null ? (
                        <Badge variant="secondary">
                          {t.occurrencesShort.replace("{count}", String(item.occurrences))}
                        </Badge>
                      ) : null}
                      <button
                        type="button"
                        className="c-card-trigger c-break"
                        style={{ fontWeight: 600, fontSize: 13 }}
                        onClick={() => onInspectHeal(item)}
                      >
                        {item.title}
                      </button>
                    </div>

                    {snippet ? (
                      <p className="c-mono c-small c-truncate c-heal-error" style={{ margin: 0 }} title={snippet}>
                        {snippet}
                      </p>
                    ) : null}
                  </div>

                  <div className="c-handoff-actions">
                    {boardId ? (
                      <FeatureLink feature={boardId} onSelect={actions.onSelectFeature} />
                    ) : null}

                    {item.devStatus ? (
                      <>
                        <Badge
                          variant="outline"
                          className={item.devStatus.running ? "c-tone-ok" : "c-tone-info"}
                        >
                          <span
                            className={item.devStatus.running ? "c-dot c-dot--pulse" : "c-dot c-dot--info"}
                            aria-hidden="true"
                          />
                          {t.devStatusLabel.replace("{station}", item.devStatus.stationLabel)}
                          {item.devStatus.elapsedMs !== null
                            ? ` · ${formatElapsed(item.devStatus.elapsedMs)}`
                            : ""}
                        </Badge>
                        {onInspectInDev ? (
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => onInspectInDev(item.devStatus!.feature)}
                          >
                            <Icon name="arrow-up-right" />
                            {t.inspectInDev}
                          </Button>
                        ) : null}
                      </>
                    ) : item.readyForDev && item.boardFeature ? (
                      actions.gate.available ? (
                        <Button
                          size="sm"
                          variant="default"
                          disabled={busy}
                          onClick={() => actions.onAction("orchestrator-take", item.boardFeature!)}
                        >
                          <Icon name="factory" />
                          {busy ? t.sendingToDev : t.sendToDev}
                        </Button>
                      ) : actions.gate.reason ? (
                        <span className="c-small c-muted">
                          {S.agentLoop.controlsUnavailable.replace("{reason}", actions.gate.reason)}
                        </span>
                      ) : null
                    ) : item.awaitingBoardRow ? (
                      <Badge variant="outline" className="c-tone-amber">
                        {t.awaitingBoardRow}
                      </Badge>
                    ) : null}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
