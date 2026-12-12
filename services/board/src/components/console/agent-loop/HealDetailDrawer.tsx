"use client";

/* Slide-over Heal Detail Drawer (F-173).
 *
 * Shows complete failure classification, error snippet, repro command/test,
 * live Dev loop linkage with 1-click Send/Inspect actions, and attempt history.
 */

import { Badge, Button, Drawer, Icon } from "@/components/console/primitives";
import { S } from "@/components/console/strings";
import type { HealItemView } from "@/lib/agent-loop";
import { formatDateTime, formatDuration, formatElapsed } from "@/lib/console-format";
import { actionKey } from "./actions";
import { healStageLabel, healStateLabel, riskTone, severityTone } from "./labels";
import type { FeatureActions } from "./types";

export function HealDetailDrawer({
  item,
  actions,
  onClose,
  onInspectInDev,
}: {
  item: HealItemView | null;
  actions: FeatureActions;
  onClose: () => void;
  onInspectInDev?: (feature: string) => void;
}) {
  const t = S.agentLoop.heal;
  const d = t.drawer;
  const none = S.agentLoop.inspector.none;

  const boardId = item ? (item.boardFeature ?? item.boardRow) : null;
  const takeBusy = item?.boardFeature
    ? actions.busyKey === actionKey("orchestrator-take", item.boardFeature)
    : false;
  const errorText = item?.errorSnippet || item?.errorLine || null;
  const reproText = item?.repro || item?.test || null;
  const stateLabel = item ? healStateLabel(item.state) : null;

  return (
    <Drawer
      open={Boolean(item)}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={item?.title ?? ""}
      subtitle={item ? `${item.id}${item.signature ? ` · ${item.signature}` : ""}` : undefined}
      headerBadge={
        item ? (
          <div className="c-row" style={{ gap: 6 }}>
            <Badge variant="outline">{healStageLabel(item.stage)}</Badge>
            {stateLabel ? <Badge variant="secondary">{stateLabel}</Badge> : null}
            {item.severity ? (
              <Badge variant="outline" className={`c-tone-${severityTone(item.severity)}`}>
                {item.severity}
              </Badge>
            ) : null}
          </div>
        ) : null
      }
    >
      {item ? (
        <>
          <div className="c-ops-subcard">
            <div className="c-spread">
              <h3>
                <Icon name="factory" />
                {d.devLinkTitle}
              </h3>
              {boardId ? <Badge variant="outline" className="c-mono">{boardId}</Badge> : null}
            </div>

            {item.devStatus ? (
              <div className="c-spread">
                <div className="c-row" style={{ gap: 8 }}>
                  <Badge
                    variant="outline"
                    className={item.devStatus.running ? "c-tone-ok" : "c-tone-info"}
                  >
                    <span
                      className={item.devStatus.running ? "c-dot c-dot--pulse" : "c-dot c-dot--info"}
                      aria-hidden="true"
                    />
                    {d.devLinkActive.replace("{station}", item.devStatus.stationLabel)}
                  </Badge>
                  {item.devStatus.worker ? (
                    <span className="c-small c-mono c-muted">{item.devStatus.worker}</span>
                  ) : null}
                  {item.devStatus.elapsedMs !== null ? (
                    <span className="c-small c-muted c-tabular">
                      {formatElapsed(item.devStatus.elapsedMs)}
                    </span>
                  ) : null}
                </div>
                <div className="c-row" style={{ gap: 6 }}>
                  {onInspectInDev ? (
                    <Button
                      size="sm"
                      variant="default"
                      onClick={() => {
                        const target = item.devStatus!.feature;
                        onClose();
                        onInspectInDev(target);
                      }}
                    >
                      <Icon name="arrow-up-right" />
                      {t.inspectInDev}
                    </Button>
                  ) : null}
                  {boardId && actions.onSelectFeature ? (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => {
                        onClose();
                        actions.onSelectFeature?.(boardId);
                      }}
                    >
                      <Icon name="external-link" />
                      {S.agentLoop.inspector.openBoard}
                    </Button>
                  ) : null}
                </div>
              </div>
            ) : item.readyForDev && item.boardFeature ? (
              <div className="c-spread">
                <p className="c-small c-muted" style={{ margin: 0 }}>
                  {d.devLinkReady.replace("{feature}", item.boardFeature)}
                </p>
                <div className="c-row" style={{ gap: 6 }}>
                  {actions.gate.available ? (
                    <Button
                      size="sm"
                      variant="default"
                      disabled={takeBusy}
                      onClick={() => actions.onAction("orchestrator-take", item.boardFeature!)}
                    >
                      <Icon name="factory" />
                      {takeBusy ? t.sendingToDev : t.sendToDev}
                    </Button>
                  ) : null}
                  {actions.onSelectFeature ? (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => {
                        onClose();
                        actions.onSelectFeature?.(item.boardFeature!);
                      }}
                    >
                      <Icon name="external-link" />
                      {S.agentLoop.inspector.openBoard}
                    </Button>
                  ) : null}
                </div>
              </div>
            ) : item.awaitingBoardRow ? (
              <p className="c-small c-muted" style={{ margin: 0 }}>
                {d.devLinkAwaiting}
              </p>
            ) : (
              <div className="c-spread">
                <p className="c-small c-muted" style={{ margin: 0 }}>
                  {d.devLinkNone}
                </p>
                {boardId && actions.onSelectFeature ? (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      onClose();
                      actions.onSelectFeature?.(boardId);
                    }}
                  >
                    <Icon name="external-link" />
                    {S.agentLoop.inspector.openBoard}
                  </Button>
                ) : null}
              </div>
            )}
          </div>

          {errorText ? (
            <div className="c-stack c-stack--sm">
              <h3 style={{ margin: 0, fontSize: 13, fontWeight: 600 }}>{d.errorTitle}</h3>
              <pre className="c-code-block">{errorText}</pre>
            </div>
          ) : null}

          {reproText ? (
            <div className="c-stack c-stack--sm">
              <h3 style={{ margin: 0, fontSize: 13, fontWeight: 600 }}>{d.reproTitle}</h3>
              <pre className="c-code-block">{reproText}</pre>
            </div>
          ) : null}

          <div className="c-stack c-stack--sm">
            <h3 style={{ margin: 0, fontSize: 13, fontWeight: 600 }}>{d.metadata}</h3>
            <dl className="c-kv-grid">
              <div className="c-kv-item">
                <dt>{d.source}</dt>
                <dd>{item.source ?? none}</dd>
              </div>
              <div className="c-kv-item">
                <dt>{d.class}</dt>
                <dd>{item.class ?? none}</dd>
              </div>
              <div className="c-kv-item">
                <dt>{d.risk}</dt>
                <dd>
                  {item.risk ? (
                    <Badge variant="outline" className={`c-tone-${riskTone(item.risk)}`}>
                      {item.risk}
                    </Badge>
                  ) : (
                    none
                  )}
                </dd>
              </div>
              <div className="c-kv-item">
                <dt>{d.tier}</dt>
                <dd>{item.tier ?? none}</dd>
              </div>
              <div className="c-kv-item">
                <dt>{d.occurrences}</dt>
                <dd>{item.occurrences !== null ? String(item.occurrences) : none}</dd>
              </div>
              <div className="c-kv-item">
                <dt>{d.playbook}</dt>
                <dd className="c-mono">{item.playbook ?? none}</dd>
              </div>
              <div className="c-kv-item">
                <dt>{d.firstSeen}</dt>
                <dd>{formatDateTime(item.firstSeen) ?? none}</dd>
              </div>
              <div className="c-kv-item">
                <dt>{d.lastSeen}</dt>
                <dd>{formatDateTime(item.lastSeen) ?? none}</dd>
              </div>
            </dl>

            {item.riskReason ? (
              <p className="c-reason-note">{item.riskReason}</p>
            ) : null}

            {item.evidencePointer ? (
              <p className="c-small c-muted c-mono c-break" style={{ margin: 0 }}>
                {d.evidence}: {item.evidencePointer}
              </p>
            ) : null}
          </div>

          <div className="c-stack c-stack--sm">
            <div className="c-row" style={{ gap: 6 }}>
              <h3 style={{ margin: 0, fontSize: 13, fontWeight: 600 }}>{d.attemptsTitle}</h3>
              <Badge variant="secondary">{item.attemptHistory.length}</Badge>
            </div>
            {item.attemptHistory.length === 0 ? (
              <div className="c-empty">{d.attemptsEmpty}</div>
            ) : (
              <ul className="c-list">
                {item.attemptHistory.map((attempt, index) => {
                  const duration = attempt.durationMs !== null ? formatDuration(attempt.durationMs) : null;
                  const stamp = formatDateTime(attempt.finishedAt ?? attempt.at ?? attempt.startedAt);
                  return (
                    <li key={attempt.id ?? `${attempt.at ?? "a"}-${index}`} style={{ flexDirection: "column", alignItems: "stretch" }}>
                      <div className="c-row" style={{ gap: 6 }}>
                        <span style={{ fontWeight: 600 }}>{attempt.action ?? attempt.playbook ?? `#${index + 1}`}</span>
                        {attempt.outcome ? <Badge variant="outline">{attempt.outcome}</Badge> : null}
                        {attempt.verified === true ? (
                          <Badge variant="outline" className="c-tone-ok">{d.verified}</Badge>
                        ) : attempt.ok === true ? (
                          <Badge variant="outline" className="c-tone-ok">{d.ok}</Badge>
                        ) : attempt.ok === false ? (
                          <Badge variant="outline" className="c-tone-danger">{d.failed}</Badge>
                        ) : null}
                        {duration ? <span className="c-small c-muted c-tabular">{duration}</span> : null}
                        {stamp ? <span className="c-small c-muted c-ms-auto c-tabular">{stamp}</span> : null}
                      </div>
                      {attempt.summary ? (
                        <p className="c-small c-muted c-break" style={{ margin: 0 }}>
                          {attempt.summary}
                        </p>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </>
      ) : null}
    </Drawer>
  );
}
