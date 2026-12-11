"use client";

/* Operator attention list (F-138).
 *
 * The attention scan already explains what needs a human. This view keeps that
 * reason verbatim and adds the one safe action per kind: approve the plan when
 * an approval is required, requeue when a job failed. When actions are not
 * writable the provisioned reason is shown instead of a dead button.
 */

import { Badge, Button, Icon } from "@/components/console/primitives";
import { S } from "@/components/console/strings";
import type { FactoryAttention } from "@/lib/agent-loop-factory";
import { actionKey, type FeatureActionKey } from "./actions";
import { FeatureLink } from "./FeatureLink";
import { factoryAttentionLabel } from "./labels";
import type { FeatureActions } from "./types";

function attentionAction(kind: FactoryAttention["kind"]): FeatureActionKey | null {
  if (kind === "approval_required") return "orchestrator-approve";
  if (kind === "failed") return "orchestrator-requeue";
  return null;
}

function attentionLabel(action: FeatureActionKey): string {
  return action === "orchestrator-approve" ? S.agentLoop.attention.approve : S.agentLoop.attention.retry;
}

export function AttentionList({ attention, actions }: { attention: FactoryAttention[]; actions: FeatureActions }) {
  const t = S.agentLoop;
  return (
    <div className="c-alert c-alert--danger" role="alert">
      <Icon name="alert" />
      <div>
        <p style={{ fontWeight: 600 }}>{t.factory.attentionTitle}</p>
        <ul className="c-list" style={{ marginTop: 6 }}>
          {attention.map((item, index) => {
            const action = attentionAction(item.kind);
            const feature = item.feature;
            const key = action && feature ? actionKey(action, feature) : null;
            const busy = key !== null && actions.busyKey === key;
            const run = action && feature ? () => actions.onAction(action, feature) : null;
            return (
              <li key={`${item.kind}-${feature ?? "none"}-${index}`}>
                <Badge variant="destructive">{factoryAttentionLabel(item.kind)}</Badge>
                {feature ? <FeatureLink feature={feature} onSelect={actions.onSelectFeature} /> : null}
                <span className="c-muted c-break" style={{ flex: 1, minWidth: 0 }}>
                  {item.reason}
                </span>
                {run && action ? (
                  actions.gate.available ? (
                    <Button
                      size="sm"
                      variant={action === "orchestrator-approve" ? "default" : "outline"}
                      disabled={busy}
                      onClick={run}
                    >
                      <Icon name={action === "orchestrator-approve" ? "check" : "refresh"} />
                      {busy ? t.attention.working : attentionLabel(action)}
                    </Button>
                  ) : actions.gate.reason ? (
                    <span className="c-small c-muted">
                      {t.controlsUnavailable.replace("{reason}", actions.gate.reason)}
                    </span>
                  ) : null
                ) : null}
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}
