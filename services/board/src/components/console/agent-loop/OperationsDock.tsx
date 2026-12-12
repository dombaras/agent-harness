"use client";

/* Compact 3-tab Bottom Operations Dock for Dev Loop (F-173).
 *
 * Consolidates Dev Timeline, live-tailed `.serve/orchestrator/runner.log`,
 * and Capacity & Health (lander lock, `.serve/*.pid`, AIMD window, 7-day
 * throughput/cycle/retry/cost + spend guard).
 */

import { Badge, Icon } from "@/components/console/primitives";
import { S } from "@/components/console/strings";
import type { AgentBudget, AgentOperations, TimelineEntry } from "@/lib/agent-loop";
import type { FactoryHealth } from "@/lib/agent-loop-factory";
import { formatCostAmount, formatDateTime, formatElapsed } from "@/lib/console-format";
import { RunnerLogView } from "./RunnerLogView";
import { TimelineCard } from "./TimelineQueueCards";

export type OperationsDockTab = "timeline" | "runnerLog" | "capacity";

function CapacityHealthTab({
  operations,
  health,
  budget,
}: {
  operations: AgentOperations;
  health: FactoryHealth;
  budget: AgentBudget;
}) {
  const t = S.agentLoop.operationsDock;
  const h = S.agentLoop.factory.health;
  const unavailable = h.unavailable;
  const { landLock, serves, aimd } = operations;

  const lockBadge = !landLock.present
    ? { label: t.landLockClear, tone: "c-tone-ok" }
    : landLock.stale
      ? { label: t.landLockStale, tone: "c-tone-danger" }
      : { label: t.landLockLive, tone: "c-tone-info" };

  const healthStats = [
    { label: h.throughput, value: health.throughput === null ? unavailable : String(health.throughput) },
    { label: h.medianCycle, value: health.medianCycleMs === null ? unavailable : formatElapsed(health.medianCycleMs) },
    { label: h.retries, value: health.retries === null ? unavailable : String(health.retries) },
    { label: h.failures, value: health.failures === null ? unavailable : String(health.failures) },
    { label: h.sampleSize, value: health.sampleSize === null ? unavailable : String(health.sampleSize) },
  ];

  const costAmount =
    health.cost.status === "available" && typeof health.cost.amount === "number"
      ? formatCostAmount(health.cost.amount, health.cost.currency ?? "USD")
      : null;

  return (
    <div className="c-ops-grid">
      <div className="c-ops-subcard">
        <div className="c-spread">
          <h3>
            <Icon name="lock" />
            {t.landLockTitle}
          </h3>
          <Badge variant="outline" className={lockBadge.tone}>
            {lockBadge.label}
          </Badge>
        </div>
        {landLock.present ? (
          <dl className="c-kv-grid">
            <div className="c-kv-item">
              <dt>{t.landLockHolder}</dt>
              <dd className="c-mono">{landLock.holder ?? "—"}</dd>
            </div>
            <div className="c-kv-item">
              <dt>{t.landLockFeature}</dt>
              <dd className="c-mono">{landLock.feature ?? "—"}</dd>
            </div>
            <div className="c-kv-item">
              <dt>{t.landLockPid}</dt>
              <dd className="c-mono">{landLock.pid ?? "—"}</dd>
            </div>
            <div className="c-kv-item">
              <dt>{t.landLockHeartbeat}</dt>
              <dd>{formatDateTime(landLock.heartbeatAt ?? landLock.since) ?? "—"}</dd>
            </div>
          </dl>
        ) : (
          <p className="c-small c-muted" style={{ margin: 0 }}>
            {t.landLockClear}
          </p>
        )}
      </div>

      <div className="c-ops-subcard">
        <div className="c-spread">
          <h3>
            <Icon name="server" />
            {t.servesTitle}
          </h3>
          <Badge variant="secondary">{serves.length}</Badge>
        </div>
        {serves.length === 0 ? (
          <p className="c-small c-muted" style={{ margin: 0 }}>
            {t.servesEmpty}
          </p>
        ) : (
          <ul className="c-list">
            {serves.map((proc) => (
              <li key={`${proc.name}-${proc.pid}`}>
                <span className="c-mono" style={{ fontWeight: 600 }}>
                  {proc.name}
                </span>
                <Badge variant="outline">PID {proc.pid}</Badge>
                {proc.heavy ? (
                  <Badge variant="outline" className="c-tone-amber">
                    {t.servesHeavy}
                  </Badge>
                ) : null}
                {proc.port ? (
                  <Badge variant="secondary">{t.servesPort.replace("{port}", String(proc.port))}</Badge>
                ) : null}
                {proc.cmd ? (
                  <span className="c-small c-muted c-mono c-truncate" style={{ width: "100%" }} title={proc.cmd}>
                    {proc.cmd}
                  </span>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="c-ops-subcard">
        <div className="c-spread">
          <h3>
            <Icon name="cpu" />
            {t.aimdTitle}
          </h3>
          {aimd.available && aimd.action ? (
            <Badge variant="outline" className="c-tone-info">
              {aimd.action}
            </Badge>
          ) : (
            <Badge variant="secondary">{unavailable}</Badge>
          )}
        </div>
        {!aimd.available ? (
          <p className="c-small c-muted" style={{ margin: 0 }}>
            {t.aimdUnavailable}
          </p>
        ) : (
          <>
            <dl className="c-kv-grid">
              <div className="c-kv-item">
                <dt>{t.aimdLimit}</dt>
                <dd>{aimd.limit !== null ? String(aimd.limit) : unavailable}</dd>
              </div>
              <div className="c-kv-item">
                <dt>{t.aimdHealthyTicks}</dt>
                <dd>{aimd.healthyTicks}</dd>
              </div>
              {aimd.cooldownUntil ? (
                <div className="c-kv-item">
                  <dt>{t.aimdCooldown}</dt>
                  <dd>{formatDateTime(aimd.cooldownUntil) ?? aimd.cooldownUntil}</dd>
                </div>
              ) : null}
            </dl>
            {aimd.reasons.length > 0 ? (
              <ul className="c-list">
                {aimd.reasons.map((entry, idx) => (
                  <li key={`${entry.code}-${idx}`}>
                    <Badge variant="outline">{entry.code}</Badge>
                    <span className="c-small c-muted">{entry.detail}</span>
                  </li>
                ))}
              </ul>
            ) : null}
          </>
        )}
      </div>

      <div className="c-ops-subcard">
        <div className="c-spread">
          <h3>
            <Icon name="activity" />
            {h.title}
          </h3>
          <Badge variant="outline">{costAmount ?? unavailable}</Badge>
        </div>
        <dl className="c-kv-grid">
          {healthStats.map((stat) => (
            <div key={stat.label} className="c-kv-item">
              <dt>{stat.label}</dt>
              <dd>{stat.value}</dd>
            </div>
          ))}
        </dl>
        <p className="c-small c-muted" style={{ margin: 0 }}>
          {costAmount
            ? h.costCoverage
                .replace("{count}", String(health.cost.coverage.attributedFeatures))
                .replace("{note}", health.cost.coverage.note)
            : `${t.budgetTitle}: ${budget.note}`}
        </p>
      </div>
    </div>
  );
}

export function OperationsDock({
  activeTab,
  onSelectTab,
  timeline,
  operations,
  health,
  budget,
  localArtifactsAvailable,
  onStartPreview,
}: {
  activeTab: OperationsDockTab;
  onSelectTab: (tab: OperationsDockTab) => void;
  timeline: TimelineEntry[];
  operations: AgentOperations;
  health: FactoryHealth;
  budget: AgentBudget;
  localArtifactsAvailable: boolean;
  onStartPreview?: () => void;
}) {
  const t = S.agentLoop.operationsDock;
  const tabs: Array<{ id: OperationsDockTab; label: string; icon: string; badge?: string | number }> = [
    { id: "timeline", label: t.tabs.timeline, icon: "history", badge: timeline.length },
    { id: "runnerLog", label: t.tabs.runnerLog, icon: "terminal" },
    {
      id: "capacity",
      label: t.tabs.capacity,
      icon: "cpu",
      badge: operations.serves.length > 0 ? operations.serves.length : undefined,
    },
  ];

  return (
    <section className="c-ops-dock" aria-label={t.label}>
      <div className="c-ops-dock-head">
        <div className="c-tabs-bar" role="tablist" aria-label={t.label} style={{ borderBottom: 0 }}>
          {tabs.map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              className="c-tab-btn"
              aria-selected={activeTab === tab.id}
              onClick={() => onSelectTab(tab.id)}
            >
              <Icon name={tab.icon} />
              <span>{tab.label}</span>
              {tab.badge !== undefined ? <Badge variant="secondary">{tab.badge}</Badge> : null}
            </button>
          ))}
        </div>
        {operations.landLock.stale ? (
          <Badge variant="destructive">{S.agentLoop.factory.attentionKinds.landerStale}</Badge>
        ) : null}
      </div>

      <div className="c-ops-dock-body">
        {activeTab === "timeline" ? <TimelineCard timeline={timeline} embedded /> : null}
        {activeTab === "runnerLog" ? (
          <RunnerLogView
            initialPreview={operations.runnerLog}
            localArtifactsAvailable={localArtifactsAvailable}
            onStartPreview={onStartPreview}
          />
        ) : null}
        {activeTab === "capacity" ? (
          <CapacityHealthTab operations={operations} health={health} budget={budget} />
        ) : null}
      </div>
    </section>
  );
}
