"use client";

/* Bounded "needs you" inbox (F-175 Slice 1).
 *
 * At most three actionable rows, each a human sentence plus exactly one primary
 * action. Reuses the F-138 feature-action keys and gate so approve/retry keep
 * working, and collapses to one quiet green line when nothing needs a human.
 */

import type { ReactNode } from "react";
import { Button, Icon } from "@/components/console/primitives";
import { S } from "@/components/console/strings";
import type { ControlState } from "@/lib/agent-loop";
import type { FactoryAttention, FactoryAttentionKind } from "@/lib/agent-loop-factory";
import { deriveNeedsYou } from "@/lib/agent-loop-view-model";
import { actionKey, type FeatureActionKey } from "./actions";
import { ControlButton } from "./ControlButton";
import type { FeatureActions } from "./types";

function needsSentence(kind: FactoryAttentionKind): string {
  const t = S.agentLoop.controlRoom;
  switch (kind) {
    case "approval_required":
      return t.needsApproval;
    case "failed":
      return t.needsFailed;
    case "paused":
      return t.needsPaused;
    case "quarantined":
      return t.needsQuarantined;
    default:
      return t.needsLanderStale;
  }
}

function featureActionFor(kind: FactoryAttentionKind): FeatureActionKey | null {
  if (kind === "approval_required") return "orchestrator-approve";
  if (kind === "failed") return "orchestrator-requeue";
  return null;
}

export function NeedsYou({
  attention,
  actions,
  resumeControl,
  onControl,
  onOpenCapacity,
}: {
  attention: FactoryAttention[];
  actions: FeatureActions;
  resumeControl?: ControlState;
  onControl: (control: ControlState) => void;
  onOpenCapacity?: () => void;
}) {
  const t = S.agentLoop.controlRoom;
  const { rows, hiddenCount } = deriveNeedsYou(attention);
  const inspect = actions.onInspectFeature ?? actions.onSelectFeature;

  if (rows.length === 0) {
    return (
      <section className="c-needs" aria-label={t.needsYou}>
        <p className="c-needs-clear">
          <span className="c-dot c-dot--on" aria-hidden="true" />
          <span>{t.allClear}</span>
        </p>
      </section>
    );
  }

  return (
    <section className="c-needs" aria-label={t.needsYou}>
      <div className="c-needs-head">
        <h2>{t.needsYou}</h2>
        <span className="c-small c-muted c-tabular">{rows.length}</span>
      </div>
      <ul className="c-needs-list">
        {rows.map((row, index) => {
          const feature = row.feature;
          const action = featureActionFor(row.kind);
          const key = action && feature ? actionKey(action, feature) : null;
          const busy = key !== null && actions.busyKey === key;
          let primary: ReactNode = null;

          if (action && feature && actions.gate.available) {
            primary = (
              <Button
                size="sm"
                variant={action === "orchestrator-approve" ? "default" : "outline"}
                disabled={busy}
                onClick={() => actions.onAction(action, feature)}
              >
                <Icon name={action === "orchestrator-approve" ? "check" : "refresh"} />
                {busy
                  ? S.agentLoop.attention.working
                  : action === "orchestrator-approve"
                    ? S.agentLoop.attention.approve
                    : S.agentLoop.attention.retry}
              </Button>
            );
          } else if (action && feature && actions.gate.reason) {
            primary = (
              <span className="c-small c-muted">
                {S.agentLoop.controlsUnavailable.replace("{reason}", actions.gate.reason)}
              </span>
            );
          } else if (row.kind === "paused" && resumeControl) {
            primary = (
              <ControlButton
                control={resumeControl}
                busy={actions.busyKey === resumeControl.key}
                variant="default"
                onRun={onControl}
              />
            );
          } else if (row.kind === "lander_stale" && onOpenCapacity) {
            primary = (
              <Button size="sm" variant="outline" onClick={onOpenCapacity}>
                <Icon name="lock" />
                {S.agentLoop.attention.openCapacity}
              </Button>
            );
          } else if (feature && inspect) {
            primary = (
              <Button size="sm" variant="outline" onClick={() => inspect(feature)}>
                <Icon name="file-text" />
                {S.agentLoop.attention.inspect}
              </Button>
            );
          }

          return (
            <li className="c-need-row" key={`${row.kind}-${feature ?? "none"}-${index}`}>
              {feature ? (
                <button
                  type="button"
                  className="c-card-trigger c-mono c-need-feature"
                  onClick={() => inspect?.(feature)}
                >
                  {feature}
                </button>
              ) : null}
              <p className="c-need-sentence">{needsSentence(row.kind)}</p>
              {primary ? <div className="c-need-action">{primary}</div> : null}
            </li>
          );
        })}
      </ul>
      {hiddenCount > 0 ? (
        <p className="c-small c-muted c-needs-more">
          {t.attentionMore.replace("{count}", String(hiddenCount))}
        </p>
      ) : null}
    </section>
  );
}
