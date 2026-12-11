"use client";

/* Orchestrator summary card (F-138).
 *
 * Active/queued counts, the next feature (linked to its board row), the reason
 * the planner gives for that pick, and the pause detail when it is paused.
 */

import { Badge, Card, CardContent, CardHeader, CardTitle, Icon } from "@/components/console/primitives";
import { S } from "@/components/console/strings";
import { formatDateTime } from "@/lib/console-format";
import type { AgentLoopResponse } from "@/lib/agent-loop";
import { FeatureLink } from "./FeatureLink";
import { orchestratorStatusVariant, statusLabel } from "./labels";

export function OrchestratorCard({
  data,
  onSelectFeature,
}: {
  data: AgentLoopResponse;
  onSelectFeature?: (feature: string) => void;
}) {
  const t = S.agentLoop;
  const orchestrator = data.orchestrator;

  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <Icon name="list" />
          {t.orchestrator.title}
        </CardTitle>
        {data.localArtifactsAvailable ? (
          <div className="c-row" style={{ gap: 6 }}>
            <span className="c-small c-muted">{t.orchestrator.statusLabel}</span>
            <Badge variant={orchestratorStatusVariant(orchestrator.status)}>
              {statusLabel(orchestrator.status)}
            </Badge>
          </div>
        ) : null}
      </CardHeader>
      <CardContent className="c-stack c-stack--sm">
        {!data.localArtifactsAvailable ? (
          <p className="c-muted" style={{ margin: 0 }}>
            {t.orchestrator.stateUnavailable}
          </p>
        ) : (
          <>
            <dl className="c-grid c-grid--3" style={{ margin: 0 }}>
              <div>
                <dt className="c-small c-muted">{t.orchestrator.active}</dt>
                <dd style={{ margin: 0, fontWeight: 500 }}>{orchestrator.activeCount}</dd>
              </div>
              <div>
                <dt className="c-small c-muted">{t.orchestrator.queued}</dt>
                <dd style={{ margin: 0, fontWeight: 500 }}>{orchestrator.queuedCount}</dd>
              </div>
              <div>
                <dt className="c-small c-muted">{t.orchestrator.nextFeature}</dt>
                <dd style={{ margin: 0, fontWeight: 500 }}>
                  {orchestrator.nextFeature ? (
                    <FeatureLink feature={orchestrator.nextFeature} onSelect={onSelectFeature} />
                  ) : (
                    t.orchestrator.none
                  )}
                </dd>
              </div>
              <div>
                <dt className="c-small c-muted">{t.nextReason.label}</dt>
                <dd style={{ margin: 0, fontWeight: 500 }}>
                  {data.nextReason ?? t.nextReason.none}
                </dd>
              </div>
            </dl>

            {orchestrator.paused ? (
              <div className="c-alert c-alert--danger" role="status" style={{ display: "block" }}>
                <p style={{ fontWeight: 600 }}>
                  {t.orchestrator.pausedDetail.replace(
                    "{detail}",
                    orchestrator.detail ?? orchestrator.reason ?? t.orchestrator.unknown,
                  )}
                </p>
                {orchestrator.reason ? (
                  <p className="c-small">{t.orchestrator.pausedCode.replace("{reason}", orchestrator.reason)}</p>
                ) : null}
                {orchestrator.since ? (
                  <p className="c-small">
                    {t.orchestrator.since.replace(
                      "{time}",
                      formatDateTime(orchestrator.since, "en-US", { timeStyle: "short" }) ?? "",
                    )}
                  </p>
                ) : null}
              </div>
            ) : null}
          </>
        )}
      </CardContent>
    </Card>
  );
}
