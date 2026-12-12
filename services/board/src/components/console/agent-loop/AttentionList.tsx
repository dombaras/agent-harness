"use client";

/* Actionable Dev Loop attention strip (F-138, F-173).
 *
 * Renders conditionally above the Dev workspace only when items require human
 * judgment (approval, failed job retry, stale lander lock, or orchestrator pause).
 */

import { Badge, Button, Icon } from "@/components/console/primitives";
import { S } from "@/components/console/strings";
import type { FactoryAttention } from "@/lib/agent-loop-factory";
import { actionKey, type FeatureActionKey } from "./actions";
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

export function AttentionList({
  attention,
  actions,
  onOpenCapacity,
}: {
  attention: FactoryAttention[];
  actions: FeatureActions;
  onOpenCapacity?: () => void;
}) {
  if (attention.length === 0) return null;
  const t = S.agentLoop;

  return (
    <div className="c-alert c-alert--danger" role="alert">
      <Icon name="alert" />
      <div style={{ flex: 1, minWidth: 0 }}>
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
                {feature ? (
                  <button
                    type="button"
                    className="c-linkbtn c-mono"
                    style={{ fontWeight: 600 }}
                    onClick={() => (actions.onInspectFeature ?? actions.onSelectFeature)?.(feature)}
                  >
                    {feature}
                  </button>
                ) : null}
                <span className="c-break" style={{ flex: 1, minWidth: 0 }}>
                  {item.reason}
                </span>
                <div className="c-row" style={{ gap: 6 }}>
                  {feature && actions.onInspectFeature ? (
                    <Button size="sm" variant="ghost" onClick={() => actions.onInspectFeature?.(feature)}>
                      {t.attention.inspect}
                    </Button>
                  ) : null}
                  {item.kind === "lander_stale" && onOpenCapacity ? (
                    <Button size="sm" variant="outline" onClick={onOpenCapacity}>
                      <Icon name="lock" />
                      {t.attention.openCapacity}
                    </Button>
                  ) : null}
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
                </div>
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}
