"use client";

import { useCallback, useEffect, useState } from "react";
import { Badge, Button, Card, CardContent, CardHeader, CardTitle, Icon, Skeleton } from "@/components/console/primitives";
import { S } from "@/components/console/strings";
import { toast } from "@/components/console/toast";
import { consoleFetch, readJson, startVisibilityPoll } from "@/components/console/api";
import { formatCostAmount, formatDateTime, formatElapsed } from "@/lib/console-format";
import type {
  AgentLane,
  AgentLaneKey,
  AgentLoopResponse,
  AgentMetric,
  ControlState,
  LaneResult,
  LaneStatus,
  OrchestratorSummary,
  QueueItem,
  TimelineEntry,
} from "@/lib/agent-loop";
import type {
  FactoryAttentionKind,
  FactoryHealth,
  FactoryItem,
  FactoryStation,
  FactoryStationKey,
  FactoryView,
} from "@/lib/agent-loop-factory";

const POLL_INTERVAL_MS = 30_000;

type ControlKey = ControlState["key"];

const LANE_ICONS: Record<AgentLaneKey, string> = {
  "run-loop": "activity",
  heal: "wrench",
  feedback: "shield",
  nightly: "clock",
  orchestrator: "list",
};

const LANE_LABELS: Record<string, string> = {
  "run-loop": S.agentLoop.laneLabels.runLoop,
  heal: S.agentLoop.laneLabels.heal,
  feedback: S.agentLoop.laneLabels.feedback,
  nightly: S.agentLoop.laneLabels.nightly,
  orchestrator: S.agentLoop.laneLabels.orchestrator,
};

const STATUS_LABELS: Record<string, string> = {
  running: S.agentLoop.status.running,
  paused: S.agentLoop.status.paused,
  idle: S.agentLoop.status.idle,
  unknown: S.agentLoop.status.unknown,
};

const RESULT_LABELS: Record<string, string> = {
  pass: S.agentLoop.result.pass,
  fail: S.agentLoop.result.fail,
  unknown: S.agentLoop.result.unknown,
};

const FACTORY_STATION_LABELS: Record<FactoryStationKey, string> = {
  intake: S.agentLoop.factory.stationLabels.intake,
  design: S.agentLoop.factory.stationLabels.design,
  implement: S.agentLoop.factory.stationLabels.implement,
  verify: S.agentLoop.factory.stationLabels.verify,
  land: S.agentLoop.factory.stationLabels.land,
  deploy: S.agentLoop.factory.stationLabels.deploy,
};

const FACTORY_PHASE_LABELS: Record<string, string> = {
  intake: S.agentLoop.factory.phaseLabels.intake,
  prep: S.agentLoop.factory.phaseLabels.prep,
  design: S.agentLoop.factory.phaseLabels.design,
  implement: S.agentLoop.factory.phaseLabels.implement,
  verify: S.agentLoop.factory.phaseLabels.verify,
  land: S.agentLoop.factory.phaseLabels.land,
  deploy: S.agentLoop.factory.phaseLabels.deploy,
  unknown: S.agentLoop.factory.phaseLabels.unknown,
};

const FACTORY_ATTENTION_LABELS: Record<FactoryAttentionKind, string> = {
  approval_required: S.agentLoop.factory.attentionKinds.approvalRequired,
  paused: S.agentLoop.factory.attentionKinds.paused,
  failed: S.agentLoop.factory.attentionKinds.failed,
  quarantined: S.agentLoop.factory.attentionKinds.quarantined,
  lander_stale: S.agentLoop.factory.attentionKinds.landerStale,
};

function laneLabel(lane: AgentLaneKey): string {
  return LANE_LABELS[lane] ?? S.agentLoop.laneLabels.orchestrator;
}

function statusLabel(status: LaneStatus): string {
  return STATUS_LABELS[status] ?? S.agentLoop.status.unknown;
}

function resultLabel(result: LaneResult): string {
  return RESULT_LABELS[result] ?? S.agentLoop.result.unknown;
}

function resultVariant(result: LaneResult) {
  return result === "fail" ? "destructive" : result === "pass" ? "default" : "secondary";
}

function factoryStationLabel(key: FactoryStationKey): string {
  return FACTORY_STATION_LABELS[key] ?? S.agentLoop.factory.stationLabels.intake;
}

function factoryPhaseLabel(phase: string): string {
  return FACTORY_PHASE_LABELS[phase] ?? phase;
}

function factoryAttentionLabel(kind: FactoryAttentionKind): string {
  return FACTORY_ATTENTION_LABELS[kind] ?? S.agentLoop.factory.attentionKinds.failed;
}

function controlLabel(key: ControlKey): string {
  switch (key) {
    case "orchestrator-pause":
      return S.agentLoop.controls.pause;
    case "orchestrator-resume":
      return S.agentLoop.controls.resume;
    case "feedback-kill":
      return S.agentLoop.controls.kill;
    default:
      return S.agentLoop.controls.unkill;
  }
}

function controlIcon(key: ControlKey): string {
  return key === "orchestrator-pause" ? "pause" : key === "orchestrator-resume" ? "play" : "shield";
}

function orchestratorStatusVariant(status: OrchestratorSummary["status"]) {
  if (status === "paused") return "destructive" as const;
  if (status === "running") return "default" as const;
  return "secondary" as const;
}

function PanelSkeleton() {
  return (
    <div className="c-stack" aria-busy="true">
      <Skeleton className="c-skeleton" />
      <div className="c-grid c-grid--3">
        {[0, 1, 2, 3, 4].map((index) => (
          <Skeleton key={index} className="c-skeleton" />
        ))}
      </div>
    </div>
  );
}

function LaneCard({ lane }: { lane: AgentLane }) {
  const t = S.agentLoop;
  const lastAt = formatDateTime(lane.lastAt ?? undefined);
  const active = lane.status === "running";

  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <Icon name={LANE_ICONS[lane.lane] ?? "activity"} />
          {laneLabel(lane.lane)}
        </CardTitle>
        <Badge variant={resultVariant(lane.lastResult)}>{resultLabel(lane.lastResult)}</Badge>
      </CardHeader>
      <CardContent className="c-stack c-stack--sm">
        <div className="c-row">
          <span className={`c-dot${active ? " c-dot--on" : ""}`} aria-hidden="true" />
          <span style={{ fontWeight: 500 }}>{statusLabel(lane.status)}</span>
          {lane.stale && lane.status !== "running" ? <Badge variant="outline">{t.stale}</Badge> : null}
        </div>
        <p className="c-muted" style={{ margin: 0 }}>
          {lane.detail ?? t.never}
        </p>
        <p className="c-small c-muted" style={{ margin: 0 }}>
          {lastAt ? t.lastSeen.replace("{time}", lastAt) : t.never}
        </p>
      </CardContent>
    </Card>
  );
}

function TimelineRow({ entry }: { entry: TimelineEntry }) {
  const time = formatDateTime(entry.at, "en-US", { timeStyle: "short" });
  return (
    <li>
      <span className="c-small c-muted" style={{ width: 96, flexShrink: 0 }}>
        {time ?? entry.at}
      </span>
      <span style={{ fontWeight: 500 }}>{laneLabel(entry.lane)}</span>
      <span className="c-break" style={{ flex: 1, minWidth: 0 }}>
        {entry.summary}
      </span>
      <Badge variant={resultVariant(entry.result)}>{resultLabel(entry.result)}</Badge>
    </li>
  );
}

function QueueRow({ item }: { item: QueueItem }) {
  const t = S.agentLoop;
  return (
    <li>
      <span className="c-small c-muted" style={{ width: 28, flexShrink: 0 }}>
        {item.order}
      </span>
      <span style={{ fontWeight: 500 }}>{item.feature}</span>
      <Badge variant="secondary">{item.phase}</Badge>
      <Badge variant="outline">{item.priority}</Badge>
      {item.next ? <Badge variant="default">{t.nextUp}</Badge> : null}
      {item.blocker ? (
        <span className="c-small" style={{ color: "var(--c-danger)" }}>
          {t.blocked}: {item.blocker}
        </span>
      ) : null}
      {item.next ? null : (
        <span className="c-ms-auto c-small c-muted">{item.state}</span>
      )}
    </li>
  );
}

function MetricCard({ metric }: { metric: AgentMetric }) {
  const t = S.agentLoop;
  const observed = formatDateTime(metric.observedAt ?? undefined);
  const known = typeof metric.value === "number";
  return (
    <Card>
      <CardContent className="c-stack c-stack--sm">
        <div className="c-spread">
          <p className="c-small c-muted" style={{ margin: 0 }}>
            {metric.key}
          </p>
          {metric.partial ? <Badge variant="secondary">{t.metricPartial}</Badge> : null}
        </div>
        <p style={{ margin: 0, fontSize: 22, fontWeight: 700 }}>
          {known ? `${metric.value} ${metric.unit}` : t.metricUnknown}
        </p>
        <p className="c-small c-muted" style={{ margin: 0 }}>
          {t.metricSource.replace("{source}", metric.source)}
          {observed ? ` · ${observed}` : ""}
        </p>
      </CardContent>
    </Card>
  );
}

function FactoryItemRow({ item }: { item: FactoryItem }) {
  const t = S.agentLoop;
  const elapsed = item.elapsedMs === null ? t.factory.elapsedUnknown : formatElapsed(item.elapsedMs);

  return (
    <li style={{ display: "block", paddingBottom: 8 }}>
      <div className="c-row">
        <span style={{ fontWeight: 500 }}>{item.feature}</span>
        <Badge variant={item.running ? "default" : "secondary"}>
          {item.running ? t.factory.running : t.factory.queued}
        </Badge>
        <Badge variant="outline">{factoryPhaseLabel(item.phase)}</Badge>
        <span className="c-ms-auto c-small c-muted">{t.factory.elapsed.replace("{duration}", elapsed)}</span>
      </div>
      {item.worker ? (
        <p className="c-small c-muted" style={{ margin: 0 }}>
          {t.factory.worker.replace("{worker}", item.worker)}
        </p>
      ) : null}
      {item.reason ? (
        <p className="c-small c-muted" style={{ margin: 0 }}>
          {t.factory.reason.replace("{reason}", item.reason)}
        </p>
      ) : null}
    </li>
  );
}

function FactoryStationCard({ station }: { station: FactoryStation }) {
  const t = S.agentLoop;
  return (
    <Card>
      <CardHeader>
        <CardTitle>{factoryStationLabel(station.key)}</CardTitle>
        <Badge variant="secondary">{station.items.length}</Badge>
      </CardHeader>
      <CardContent>
        {station.items.length === 0 ? (
          <p className="c-muted" style={{ margin: 0 }}>
            {t.factory.stationEmpty}
          </p>
        ) : (
          <ul className="c-list">
            {station.items.map((item, index) => (
              <FactoryItemRow key={`${item.feature}-${item.phase}-${index}`} item={item} />
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

function FactoryHealthCard({ health }: { health: FactoryHealth }) {
  const t = S.agentLoop.factory.health;
  const unavailable = t.unavailable;
  const stats = [
    { key: "throughput", label: t.throughput, value: health.throughput === null ? unavailable : String(health.throughput) },
    {
      key: "medianCycle",
      label: t.medianCycle,
      value: health.medianCycleMs === null ? unavailable : formatElapsed(health.medianCycleMs),
    },
    { key: "retries", label: t.retries, value: health.retries === null ? unavailable : String(health.retries) },
    { key: "failures", label: t.failures, value: health.failures === null ? unavailable : String(health.failures) },
    {
      key: "sampleSize",
      label: t.sampleSize,
      value: health.sampleSize === null ? unavailable : String(health.sampleSize),
    },
  ];
  const costAmount =
    health.cost.status === "available" && typeof health.cost.amount === "number"
      ? formatCostAmount(health.cost.amount, health.cost.currency ?? "USD")
      : null;

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t.title}</CardTitle>
      </CardHeader>
      <CardContent className="c-stack c-stack--sm">
        <dl className="c-grid c-grid--5" style={{ margin: 0 }}>
          {stats.map((stat) => (
            <div key={stat.key}>
              <dt className="c-small c-muted">{stat.label}</dt>
              <dd style={{ margin: 0, fontWeight: 500 }}>{stat.value}</dd>
            </div>
          ))}
        </dl>
        <div style={{ borderTop: "1px solid var(--c-border)", paddingTop: 10 }}>
          <div className="c-row">
            <span className="c-small c-muted">{t.cost}</span>
            {costAmount !== null ? <span style={{ fontWeight: 500 }}>{costAmount}</span> : <Badge variant="secondary">{unavailable}</Badge>}
          </div>
          {costAmount !== null ? (
            <p className="c-small c-muted" style={{ margin: "4px 0 0" }}>
              {t.costCoverage
                .replace("{count}", String(health.cost.coverage.attributedFeatures))
                .replace("{note}", health.cost.coverage.note)}
            </p>
          ) : null}
        </div>
      </CardContent>
    </Card>
  );
}

function FactorySection({ factory }: { factory: FactoryView }) {
  const t = S.agentLoop;
  const refreshed = formatDateTime(factory.refreshedAt, "en-US", { timeStyle: "short" });

  return (
    <section className="c-stack c-stack--sm" aria-labelledby="agent-loop-factory">
      <div className="c-spread">
        <div>
          <h2 id="agent-loop-factory" className="c-row" style={{ margin: 0, fontSize: 17, fontWeight: 600 }}>
            <Icon name="factory" />
            {t.factory.title}
          </h2>
          <p className="c-small c-muted" style={{ margin: "2px 0 0" }}>
            {t.factory.subtitle}
          </p>
        </div>
        <p className="c-small c-muted" style={{ margin: 0 }}>
          {t.factory.refreshedAt.replace("{time}", refreshed ?? "")}
        </p>
      </div>

      {factory.attention.length > 0 ? (
        <div className="c-alert c-alert--danger" role="alert">
          <Icon name="alert" />
          <div>
            <p style={{ fontWeight: 600 }}>{t.factory.attentionTitle}</p>
            <ul className="c-list" style={{ marginTop: 6 }}>
              {factory.attention.map((item, index) => (
                <li key={`${item.kind}-${item.feature ?? "none"}-${index}`}>
                  <Badge variant="destructive">{factoryAttentionLabel(item.kind)}</Badge>
                  {item.feature ? <span style={{ fontWeight: 500 }}>{item.feature}</span> : null}
                  <span className="c-muted c-break" style={{ flex: 1, minWidth: 0 }}>
                    {item.reason}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        </div>
      ) : null}

      {factory.empty ? (
        <p className="c-small c-muted" style={{ margin: 0 }}>
          {t.factory.empty}
        </p>
      ) : null}

      <div className="c-grid c-grid--3">
        {factory.stations.map((station) => (
          <FactoryStationCard key={station.key} station={station} />
        ))}
      </div>

      {!factory.intake.available ? (
        <p className="c-small c-muted" style={{ margin: 0 }}>
          {t.factory.intakeUnavailable.replace("{note}", factory.intake.note)}
        </p>
      ) : null}

      <FactoryHealthCard health={factory.health} />
    </section>
  );
}

export function AgentLoopPanel({ token }: { token: string }) {
  const t = S.agentLoop;
  const [data, setData] = useState<AgentLoopResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<ControlKey | null>(null);

  const load = useCallback(
    async (background = false) => {
      if (!background) setLoading(true);
      try {
        const response = await consoleFetch(token, "/api/console/agent-loop");
        const payload = await readJson<AgentLoopResponse>(response);
        setData(payload);
        setError(null);
      } catch (caught) {
        setError(caught instanceof Error ? caught.message : t.loadFailed);
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [token, t.loadFailed],
  );

  useEffect(() => {
    const initial = window.setTimeout(() => void load(false), 0);
    const stopPolling = startVisibilityPoll({ intervalMs: POLL_INTERVAL_MS, poll: () => void load(true) });
    return () => {
      stopPolling();
      window.clearTimeout(initial);
    };
  }, [load]);

  const refresh = () => {
    setRefreshing(true);
    void load(true);
  };

  const runControl = async (control: ControlState) => {
    if (!control.available) return;
    if (control.requiresConfirm) {
      const confirmed = window.confirm(
        control.key === "orchestrator-pause" ? t.confirmPause : t.confirmKill,
      );
      if (!confirmed) return;
    }
    setBusy(control.key);
    try {
      const response = await consoleFetch(token, "/api/console/agent-loop/actions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: control.key }),
      });
      await readJson<{ ok: boolean }>(response);
      toast.success(t.actionOk);
      await load(true);
    } catch (caught) {
      toast.error(caught instanceof Error ? caught.message : t.actionFailed);
    } finally {
      setBusy(null);
    }
  };

  if (loading && !data) return <PanelSkeleton />;

  if (!data) {
    return (
      <div className="c-alert c-alert--danger" role="alert">
        <Icon name="alert" />
        <div>
          <p>{error ?? t.loadFailed}</p>
          <Button size="sm" variant="outline" onClick={() => void load(false)}>
            {t.refresh}
          </Button>
        </div>
      </div>
    );
  }

  const overall = data.verdict.overall;
  const overallVariant = overall === "healthy" ? "default" : overall === "attention" ? "destructive" : "secondary";
  const idleEmpty =
    data.localArtifactsAvailable &&
    data.lanes.every((lane) => lane.status === "unknown") &&
    data.timeline.length === 0 &&
    data.queue.length === 0;
  const orchestratorControl = data.controls.find(
    (control) => control.key === (data.orchestrator.paused ? "orchestrator-resume" : "orchestrator-pause"),
  );
  const feedbackControls = data.controls.filter((control) => control.key.startsWith("feedback-"));
  const runLoopLane = data.lanes.find((lane) => lane.lane === "run-loop");
  const loopRunning = runLoopLane?.status === "running";
  const queueStalled =
    !data.orchestrator.paused && data.orchestrator.activeCount === 0 && data.orchestrator.queuedCount > 0;

  return (
    <div className="c-stack">
      {data.limitation ? (
        <div className="c-alert c-alert--amber" role="status">
          <Icon name="alert" />
          <div>
            <p style={{ fontWeight: 600 }}>{t.limitationTitle}</p>
            <p className="c-small">{t.limitationBody}</p>
          </div>
        </div>
      ) : null}

      {data.localArtifactsAvailable && runLoopLane ? (
        <div className="c-row" style={{ border: "1px solid var(--c-border)", borderRadius: 10, background: "var(--c-muted-bg)", padding: 12, columnGap: 24, rowGap: 6 }}>
          <div className="c-row" style={{ gap: 6 }}>
            <span className={`c-dot${loopRunning ? " c-dot--on" : " c-dot--warn"}`} aria-hidden="true" />
            <span style={{ fontWeight: 500 }}>{t.loopStatus.title}</span>
            <Badge variant={loopRunning ? "default" : "secondary"}>
              {loopRunning ? t.loopStatus.running : t.loopStatus.stopped}
            </Badge>
            <span className="c-muted c-small">
              {loopRunning
                ? t.loopStatus.runningDetail.replace(
                    "{time}",
                    runLoopLane.lastAt
                      ? formatDateTime(runLoopLane.lastAt, "en-US", { timeStyle: "short" }) ?? ""
                      : t.verdict.unknownActivity,
                  )
                : t.loopStatus.stoppedDetail}
            </span>
          </div>
          <div className="c-row" style={{ gap: 6 }}>
            <span style={{ fontWeight: 500 }}>{t.loopStatus.queueTitle}</span>
            <Badge
              variant={
                data.orchestrator.paused ? "destructive" : data.orchestrator.activeCount > 0 ? "default" : "secondary"
              }
            >
              {data.orchestrator.paused
                ? t.loopStatus.paused
                : data.orchestrator.activeCount > 0
                  ? t.loopStatus.queueActive
                      .replace("{active}", String(data.orchestrator.activeCount))
                      .replace("{queued}", String(data.orchestrator.queuedCount))
                  : t.loopStatus.queueIdle}
            </Badge>
            {data.orchestrator.paused && data.orchestrator.detail ? (
              <span className="c-muted c-small">{data.orchestrator.detail}</span>
            ) : queueStalled ? (
              <span className="c-muted c-small">
                {t.loopStatus.queueStalled.replace("{queued}", String(data.orchestrator.queuedCount))}
              </span>
            ) : null}
          </div>
        </div>
      ) : null}

      <Card>
        <CardContent className="c-spread">
          <div>
            <p className="c-small c-muted" style={{ margin: 0 }}>
              {t.verdict.label}
            </p>
            <div className="c-row" style={{ gap: 6 }}>
              <Icon name="check-circle" />
              <Badge variant={overallVariant}>
                {overall === "healthy" ? t.verdict.healthy : overall === "attention" ? t.verdict.attention : t.verdict.unknown}
              </Badge>
            </div>
            <p className="c-small c-muted" style={{ margin: 0 }}>
              {data.verdict.reason}
            </p>
          </div>
          <div>
            <p className="c-small c-muted" style={{ margin: 0 }}>
              {t.verdict.activity}
            </p>
            <p style={{ margin: 0, fontWeight: 500 }}>
              {data.verdict.currentActivity === "idle"
                ? t.verdict.idle
                : data.verdict.currentActivity === "unknown"
                  ? t.verdict.unknownActivity
                  : data.verdict.currentActivity}
            </p>
          </div>
          <div className="c-row" style={{ gap: 12 }}>
            <p className="c-small c-muted" style={{ margin: 0 }}>
              {t.lastUpdated.replace("{time}", formatDateTime(data.generatedAt, "en-US", { timeStyle: "short" }) ?? "")}
            </p>
            <Button variant="outline" size="sm" onClick={refresh} disabled={refreshing}>
              <Icon name="refresh" className={refreshing ? "c-spin" : undefined} />
              {t.refresh}
            </Button>
          </div>
        </CardContent>
      </Card>

      {error ? (
        <div className="c-alert c-alert--danger" role="alert">
          <Icon name="alert" />
          <p>{error}</p>
        </div>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>
            <Icon name="list" />
            {t.orchestrator.title}
          </CardTitle>
          {data.localArtifactsAvailable ? (
            <div className="c-row" style={{ gap: 6 }}>
              <span className="c-small c-muted">{t.orchestrator.statusLabel}</span>
              <Badge variant={orchestratorStatusVariant(data.orchestrator.status)}>
                {statusLabel(data.orchestrator.status)}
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
                  <dd style={{ margin: 0, fontWeight: 500 }}>{data.orchestrator.activeCount}</dd>
                </div>
                <div>
                  <dt className="c-small c-muted">{t.orchestrator.queued}</dt>
                  <dd style={{ margin: 0, fontWeight: 500 }}>{data.orchestrator.queuedCount}</dd>
                </div>
                <div>
                  <dt className="c-small c-muted">{t.orchestrator.nextFeature}</dt>
                  <dd style={{ margin: 0, fontWeight: 500 }}>
                    {data.orchestrator.nextFeature ?? t.orchestrator.none}
                  </dd>
                </div>
              </dl>

              {data.orchestrator.paused ? (
                <div className="c-alert c-alert--danger" role="status" style={{ display: "block" }}>
                  <p style={{ fontWeight: 600 }}>
                    {t.orchestrator.pausedDetail.replace(
                      "{detail}",
                      data.orchestrator.detail ?? data.orchestrator.reason ?? t.orchestrator.unknown,
                    )}
                  </p>
                  {data.orchestrator.reason ? (
                    <p className="c-small">
                      {t.orchestrator.pausedCode.replace("{reason}", data.orchestrator.reason)}
                    </p>
                  ) : null}
                  {data.orchestrator.since ? (
                    <p className="c-small">
                      {t.orchestrator.since.replace(
                        "{time}",
                        formatDateTime(data.orchestrator.since, "en-US", { timeStyle: "short" }) ?? "",
                      )}
                    </p>
                  ) : null}
                </div>
              ) : null}

              {orchestratorControl ? (
                <div>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={!orchestratorControl.available || busy === orchestratorControl.key}
                    onClick={() => void runControl(orchestratorControl)}
                  >
                    <Icon name={controlIcon(orchestratorControl.key)} />
                    {controlLabel(orchestratorControl.key)}
                  </Button>
                  {!orchestratorControl.available && orchestratorControl.reason ? (
                    <p className="c-small c-muted" style={{ margin: "4px 0 0", maxWidth: 260 }}>
                      {t.controlsUnavailable.replace("{reason}", orchestratorControl.reason)}
                    </p>
                  ) : null}
                </div>
              ) : null}
            </>
          )}
        </CardContent>
      </Card>

      {idleEmpty ? (
        <Card>
          <CardContent className="c-stack" style={{ alignItems: "center", textAlign: "center", padding: "40px 16px" }}>
            <Icon name="activity" />
            <p style={{ margin: 0, fontWeight: 500 }}>{t.empty}</p>
            <p className="c-small c-muted" style={{ margin: 0 }}>
              {t.emptyHint}
            </p>
          </CardContent>
        </Card>
      ) : (
        <>
          <FactorySection factory={data.factory} />

          <section className="c-stack c-stack--sm" aria-labelledby="agent-loop-lanes">
            <h2 id="agent-loop-lanes" style={{ margin: 0, fontSize: 17, fontWeight: 600 }}>
              {t.lanesTitle}
            </h2>
            <div className="c-grid c-grid--3">
              {data.lanes.map((lane) => (
                <LaneCard key={lane.lane} lane={lane} />
              ))}
            </div>
          </section>

          <div className="c-grid c-grid--2">
            <section className="c-stack c-stack--sm" aria-labelledby="agent-loop-timeline">
              <h2 id="agent-loop-timeline" style={{ margin: 0, fontSize: 17, fontWeight: 600 }}>
                {t.timelineTitle}
              </h2>
              <Card>
                <CardContent>
                  {data.timeline.length === 0 ? (
                    <p className="c-small c-muted" style={{ margin: 0 }}>
                      {t.timelineEmpty}
                    </p>
                  ) : (
                    <ul className="c-list">
                      {data.timeline.map((entry, index) => (
                        <TimelineRow key={`${entry.at}-${index}`} entry={entry} />
                      ))}
                    </ul>
                  )}
                </CardContent>
              </Card>
            </section>

            <section className="c-stack c-stack--sm" aria-labelledby="agent-loop-queue">
              <h2 id="agent-loop-queue" style={{ margin: 0, fontSize: 17, fontWeight: 600 }}>
                {t.queueTitle}
              </h2>
              <Card>
                <CardContent>
                  {data.queue.length === 0 ? (
                    <p className="c-small c-muted" style={{ margin: 0 }}>
                      {t.queueEmpty}
                    </p>
                  ) : (
                    <ul className="c-list">
                      {data.queue.map((item) => (
                        <QueueRow key={item.id} item={item} />
                      ))}
                    </ul>
                  )}
                </CardContent>
              </Card>
            </section>
          </div>

          <section className="c-stack c-stack--sm" aria-labelledby="agent-loop-metrics">
            <h2 id="agent-loop-metrics" style={{ margin: 0, fontSize: 17, fontWeight: 600 }}>
              {t.metricsTitle}
            </h2>
            {data.metrics.length === 0 ? (
              <p className="c-small c-muted" style={{ margin: 0 }}>
                {t.metricUnknown}
              </p>
            ) : (
              <div className="c-grid c-grid--3">
                {data.metrics.map((metric) => (
                  <MetricCard key={metric.key} metric={metric} />
                ))}
              </div>
            )}
          </section>

          <section className="c-stack c-stack--sm" aria-labelledby="agent-loop-controls">
            <h2 id="agent-loop-controls" style={{ margin: 0, fontSize: 17, fontWeight: 600 }}>
              {t.controlsTitle}
            </h2>
            <div className="c-row">
              {feedbackControls.map((control) => (
                <div key={control.key}>
                  <Button
                    variant={control.key.endsWith("kill") ? "destructive" : "outline"}
                    size="sm"
                    disabled={!control.available || busy === control.key}
                    onClick={() => void runControl(control)}
                  >
                    <Icon name={controlIcon(control.key)} />
                    {controlLabel(control.key)}
                  </Button>
                  {!control.available && control.reason ? (
                    <p className="c-small c-muted" style={{ margin: "4px 0 0", maxWidth: 260 }}>
                      {t.controlsUnavailable.replace("{reason}", control.reason)}
                    </p>
                  ) : null}
                </div>
              ))}
            </div>
          </section>
        </>
      )}
    </div>
  );
}
