"use client";

/* Heal Loop 1-row Command Bar + Safety Guards (F-173).
 *
 * Dedicated Heal controls with zero Dev runner bleed: policy mode badge,
 * inline safety guard pills, interactive kill-switch toggle (2-step confirm on
 * engage), last-run timestamp, and refresh.
 */

import { Badge, Button, Icon } from "@/components/console/primitives";
import { S } from "@/components/console/strings";
import type { ControlState, HealView } from "@/lib/agent-loop";
import { formatDateTime } from "@/lib/console-format";
import { ControlButton } from "./ControlButton";
import { healModeLabel, healModeTone } from "./labels";

export function HealCommandBar({
  heal,
  controls,
  localArtifactsAvailable,
  busyKey,
  refreshing,
  onControl,
  onRefresh,
}: {
  heal: HealView;
  controls: ControlState[];
  localArtifactsAvailable: boolean;
  busyKey: string | null;
  refreshing: boolean;
  onControl: (control: ControlState) => void;
  onRefresh: () => void;
}) {
  const t = S.agentLoop.heal;
  const guards = heal.guards ?? {
    killSwitch: heal.killSwitch,
    redMain: heal.redMain,
    errorBudgetFrozen: heal.errorBudgetFrozen,
    consecutiveFailures: heal.consecutiveFailures,
    breakerUntil: heal.breakerUntil,
  };

  const breakerAt = guards.breakerUntil
    ? (formatDateTime(guards.breakerUntil) ?? guards.breakerUntil)
    : null;
  const lastRunAt = heal.lastRunAt ? (formatDateTime(heal.lastRunAt, "en-US", { timeStyle: "short" }) ?? heal.lastRunAt) : null;
  const anyTripped =
    guards.killSwitch ||
    guards.redMain ||
    guards.errorBudgetFrozen ||
    Boolean(guards.breakerUntil) ||
    guards.consecutiveFailures > 0;

  const modeTone = healModeTone(heal.mode);
  const killControl = controls.find(
    (entry) => entry.key === (guards.killSwitch ? "feedback-unkill" : "feedback-kill"),
  );

  return (
    <section className="c-command-bar" aria-label={t.title}>
      <div className="c-command-group">
        <h1 className="c-command-title">
          <Icon name="wrench" />
          <span>{t.title}</span>
        </h1>
        <Badge variant="outline" className={`c-tone-${modeTone}`}>
          {t.policyMode}: {healModeLabel(heal.mode)}
        </Badge>
        <span className="c-command-sep" aria-hidden="true" />
        {anyTripped ? (
          <>
            {guards.killSwitch ? (
              <Badge variant="destructive">{t.killSwitch}</Badge>
            ) : null}
            {guards.redMain ? (
              <Badge variant="destructive">{t.redMain}</Badge>
            ) : null}
            {guards.errorBudgetFrozen ? (
              <Badge variant="outline" className="c-tone-amber">{t.errorBudgetFrozen}</Badge>
            ) : null}
            {breakerAt ? (
              <Badge variant="outline" className="c-tone-amber">
                {t.breakerUntil.replace("{time}", breakerAt)}
              </Badge>
            ) : null}
            {guards.consecutiveFailures > 0 ? (
              <Badge variant="outline" className="c-tone-amber">
                {t.consecutiveFailures.replace("{count}", String(guards.consecutiveFailures))}
              </Badge>
            ) : null}
          </>
        ) : (
          <Badge variant="outline" className="c-tone-ok">
            <span className="c-dot c-dot--on" aria-hidden="true" />
            {t.noGuards}
          </Badge>
        )}
        {lastRunAt ? (
          <span className="c-small c-muted c-tabular">
            {t.lastRun.replace("{time}", lastRunAt)}
          </span>
        ) : null}
      </div>

      <div className="c-command-group">
        {localArtifactsAvailable && killControl ? (
          <ControlButton
            control={killControl}
            busy={busyKey === killControl.key}
            variant={killControl.key === "feedback-kill" ? "destructive" : "outline"}
            onRun={onControl}
          />
        ) : null}
        <Button
          variant="outline"
          size="sm"
          disabled={refreshing}
          onClick={onRefresh}
          aria-label={S.agentLoop.refresh}
        >
          <Icon name="refresh" className={refreshing ? "c-spin" : undefined} />
          {S.agentLoop.refresh}
        </Button>
      </div>
    </section>
  );
}
