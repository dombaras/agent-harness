"use client";

/* Heal loop section (F-168).
 *
 * The self-heal pipeline as the operator sees it: safety guards first, the
 * headline counts, then the fix items ready to enter the dev loop (their
 * board row is the handoff), and finally every fix item grouped by heal
 * stage — Classified → In repair → Blocked → Closed. Closed trails, capped,
 * so the actionable work stays above the history.
 */

import { Badge, Button, Card, CardContent, CardHeader, CardTitle, Icon } from "@/components/console/primitives";
import { S } from "@/components/console/strings";
import { formatDateTime } from "@/lib/console-format";
import type { HealItemView, HealStage, HealView } from "@/lib/agent-loop";
import { actionKey } from "./actions";
import { FeatureLink } from "./FeatureLink";
import { healStageLabel, healStateLabel } from "./labels";
import type { FeatureActions } from "./types";

const CLOSED_CAP = 10;
const STAGE_ORDER: HealStage[] = ["classified", "attempting", "blocked", "closed"];

function severityVariant(severity: string | null): "destructive" | "secondary" {
  return severity && /high|critical/i.test(severity) ? "destructive" : "secondary";
}

function GuardStrip({ heal }: { heal: HealView }) {
  const t = S.agentLoop.heal;
  const breakerAt = heal.breakerUntil ? (formatDateTime(heal.breakerUntil) ?? heal.breakerUntil) : null;
  const lastRunAt = heal.lastRunAt ? (formatDateTime(heal.lastRunAt) ?? heal.lastRunAt) : null;
  const tripped = heal.killSwitch || Boolean(heal.breakerUntil) || heal.redMain || heal.errorBudgetFrozen || heal.consecutiveFailures > 0;

  return (
    <div className="c-heal-guards">
      {tripped ? (
        <>
          {heal.killSwitch ? <Badge variant="destructive">{t.killSwitch}</Badge> : null}
          {breakerAt ? <Badge variant="secondary">{t.breakerUntil.replace("{time}", breakerAt)}</Badge> : null}
          {heal.redMain ? <Badge variant="destructive">{t.redMain}</Badge> : null}
          {heal.errorBudgetFrozen ? <Badge variant="secondary">{t.errorBudgetFrozen}</Badge> : null}
          {heal.consecutiveFailures > 0 ? (
            <Badge variant="secondary">
              {t.consecutiveFailures.replace("{count}", String(heal.consecutiveFailures))}
            </Badge>
          ) : null}
        </>
      ) : (
        <span className="c-small c-muted">{t.noGuards}</span>
      )}
      {lastRunAt ? <span className="c-small c-muted c-ms-auto">{t.lastRun.replace("{time}", lastRunAt)}</span> : null}
    </div>
  );
}

function HealStats({ heal }: { heal: HealView }) {
  const t = S.agentLoop.heal;
  const stats = [
    { label: t.stats.open, value: heal.openCount, danger: false },
    { label: t.stats.ready, value: heal.readyCount, danger: false },
    { label: t.stats.blocked, value: heal.blockedCount, danger: heal.blockedCount > 0 },
    { label: t.stats.classified, value: heal.classifiedCount, danger: false },
    { label: t.stats.closed, value: heal.closedCount, danger: false },
  ];
  return (
    <div className="c-grid c-grid--5">
      {stats.map((stat) => (
        <div key={stat.label} className="c-stat">
          <p>{stat.label}</p>
          <p style={stat.danger ? { color: "var(--c-danger)" } : undefined}>{stat.value}</p>
        </div>
      ))}
    </div>
  );
}

function ReadyItem({ item, actions }: { item: HealItemView; actions: FeatureActions }) {
  const t = S.agentLoop;
  const feature = item.boardFeature;
  const busy = feature ? actions.busyKey === actionKey("orchestrator-take", feature) : false;

  return (
    <li className="c-heal-ready-item">
      <div className="c-row">
        <p className="c-break" style={{ margin: 0, fontWeight: 600, flex: 1, minWidth: 0 }}>
          {item.title}
        </p>
        {feature ? <FeatureLink feature={feature} onSelect={actions.onSelectFeature} /> : null}
      </div>
      <div className="c-row">
        {item.source ? <Badge variant="outline">{item.source}</Badge> : null}
        {item.severity ? <Badge variant={severityVariant(item.severity)}>{item.severity}</Badge> : null}
        {item.occurrences !== null ? (
          <span className="c-small c-muted">
            {t.heal.occurrences.replace("{count}", String(item.occurrences))}
          </span>
        ) : null}
        {feature && actions.gate.available ? (
          <Button
            size="sm"
            className="c-ms-auto"
            disabled={busy}
            onClick={() => actions.onAction("orchestrator-take", feature)}
          >
            <Icon name="factory" />
            {busy ? t.intake.taking : t.intake.take}
          </Button>
        ) : null}
      </div>
      {!actions.gate.available && actions.gate.reason ? (
        <p className="c-small c-muted" style={{ margin: 0 }}>
          {t.controlsUnavailable.replace("{reason}", actions.gate.reason)}
        </p>
      ) : null}
    </li>
  );
}

function ReadyCard({ heal, actions }: { heal: HealView; actions: FeatureActions }) {
  const t = S.agentLoop.heal;
  const ready = heal.items.filter((item) => item.readyForDev);
  if (heal.readyCount === 0 || ready.length === 0) return null;
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t.readyTitle}</CardTitle>
        <Badge variant="default">{heal.readyCount}</Badge>
      </CardHeader>
      <CardContent>
        <ul className="c-list">
          {ready.map((item) => (
            <ReadyItem key={item.id} item={item} actions={actions} />
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}

function HealItemCard({ item, actions }: { item: HealItemView; actions: FeatureActions }) {
  const t = S.agentLoop;
  const lastSeen = item.lastSeen ? (formatDateTime(item.lastSeen) ?? item.lastSeen) : null;
  const stateBadge = healStateLabel(item.state);
  const stateVariant =
    item.state === "verified" || item.state === "landed"
      ? "default"
      : item.state === "escalated" || item.state === "reverted"
        ? "destructive"
        : "outline";

  return (
    <article className="c-heal-item">
      <p className="c-break" style={{ fontWeight: 600 }}>
        {item.title}
      </p>
      <div className="c-row">
        {item.source ? <Badge variant="outline">{item.source}</Badge> : null}
        {item.severity ? <Badge variant={severityVariant(item.severity)}>{item.severity}</Badge> : null}
        {stateBadge ? <Badge variant={stateVariant}>{stateBadge}</Badge> : null}
        {item.readyForDev ? <Badge variant="default">{t.heal.readyForDev}</Badge> : null}
        {item.awaitingBoardRow ? <Badge variant="outline">{t.heal.awaitingBoardRow}</Badge> : null}
      </div>
      {item.occurrences !== null ? (
        <p className="c-small c-muted">{t.heal.occurrences.replace("{count}", String(item.occurrences))}</p>
      ) : null}
      {lastSeen ? <p className="c-small c-muted">{t.lastSeen.replace("{time}", lastSeen)}</p> : null}
      <p className="c-small c-muted">
        {t.heal.attempts.replace("{count}", String(item.attempts))}
        {item.lastAttempt ? ` · ${t.heal.lastAttempt.replace("{outcome}", item.lastAttempt)}` : ""}
      </p>
      {item.playbook ? (
        <p className="c-small c-muted c-break">{t.heal.playbook.replace("{playbook}", item.playbook)}</p>
      ) : null}
      {item.errorLine ? (
        <p className="c-mono c-small c-truncate c-heal-error" title={item.errorLine}>
          {item.errorLine}
        </p>
      ) : null}
      {item.boardFeature ? (
        <div className="c-row">
          <FeatureLink feature={item.boardFeature} onSelect={actions.onSelectFeature} />
        </div>
      ) : null}
    </article>
  );
}

function StageColumn({
  stage,
  items,
  actions,
}: {
  stage: HealStage;
  items: HealItemView[];
  actions: FeatureActions;
}) {
  const t = S.agentLoop.heal;
  const shown = stage === "closed" ? items.slice(0, CLOSED_CAP) : items;
  const more = stage === "closed" ? items.length - shown.length : 0;

  return (
    <section className="c-stack c-stack--sm" aria-label={healStageLabel(stage)}>
      <div className="c-row">
        <h3 style={{ margin: 0, fontSize: 14, fontWeight: 600 }}>{healStageLabel(stage)}</h3>
        <Badge variant={stage === "blocked" && items.length > 0 ? "destructive" : "secondary"}>{items.length}</Badge>
      </div>
      {shown.length === 0 ? (
        <p className="c-small c-muted" style={{ margin: 0 }}>
          {t.stageEmpty}
        </p>
      ) : (
        <div className="c-heal-stage-list">
          {shown.map((item) => (
            <HealItemCard key={item.id} item={item} actions={actions} />
          ))}
        </div>
      )}
      {more > 0 ? (
        <p className="c-small c-muted" style={{ margin: 0 }}>
          {t.moreClosed.replace("{count}", String(more))}
        </p>
      ) : null}
    </section>
  );
}

export function HealSection({ heal, actions }: { heal: HealView; actions: FeatureActions }) {
  const t = S.agentLoop.heal;
  return (
    <section className="c-stack c-stack--sm" aria-labelledby="agent-loop-heal">
      <div>
        <h2 id="agent-loop-heal" className="c-row" style={{ margin: 0, fontSize: 17, fontWeight: 600 }}>
          <Icon name="wrench" />
          {t.title}
        </h2>
        <p className="c-small c-muted" style={{ margin: "2px 0 0" }}>
          {t.subtitle}
        </p>
      </div>

      {!heal.available ? (
        <p className="c-empty" style={{ margin: 0 }}>
          {t.unavailable}
        </p>
      ) : (
        <>
          <GuardStrip heal={heal} />
          <HealStats heal={heal} />
          <ReadyCard heal={heal} actions={actions} />
          {heal.items.length === 0 ? (
            <p className="c-small c-muted" style={{ margin: 0 }}>
              {t.empty}
            </p>
          ) : (
            <div className="c-heal-stages">
              {STAGE_ORDER.map((stage) => (
                <StageColumn
                  key={stage}
                  stage={stage}
                  items={heal.items.filter((item) => item.stage === stage)}
                  actions={actions}
                />
              ))}
            </div>
          )}
        </>
      )}
    </section>
  );
}
