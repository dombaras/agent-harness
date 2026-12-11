"use client";

import { useCallback, useEffect, useState } from "react";
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Clock,
  Factory,
  ListOrdered,
  Pause,
  Play,
  RefreshCw,
  ShieldAlert,
  Wrench,
} from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { StateError } from "@/components/superadmin/StateError";
import { formatDateTime } from "@/lib/format-date";
import { startVisibilityPoll } from "@/lib/visibility-poll";
import { cn } from "@/lib/utils";
import type {
  AgentLane,
  AgentLaneKey,
  AgentLoopResponse,
  AgentMetric,
  ControlState,
  FactoryAttentionKind,
  FactoryHealth,
  FactoryItem,
  FactoryStation,
  FactoryStationKey,
  FactoryView,
  LaneResult,
  LaneStatus,
  OrchestratorSummary,
  QueueItem,
  TimelineEntry,
} from "@/lib/agent-loop";

const POLL_INTERVAL_MS = 30_000;

type ControlKey = ControlState["key"];

const LANE_ICONS: Record<AgentLaneKey, typeof Activity> = {
  "run-loop": Activity,
  heal: Wrench,
  feedback: ShieldAlert,
  nightly: Clock,
  orchestrator: ListOrdered,
};

const LANE_LABEL_KEYS: Record<string, string> = {
  "run-loop": "agentLoop.laneLabels.runLoop",
  heal: "agentLoop.laneLabels.heal",
  feedback: "agentLoop.laneLabels.feedback",
  nightly: "agentLoop.laneLabels.nightly",
  orchestrator: "agentLoop.laneLabels.orchestrator",
};

const STATUS_LABEL_KEYS: Record<string, string> = {
  running: "agentLoop.status.running",
  paused: "agentLoop.status.paused",
  idle: "agentLoop.status.idle",
  unknown: "agentLoop.status.unknown",
};

const RESULT_LABEL_KEYS: Record<string, string> = {
  pass: "agentLoop.result.pass",
  fail: "agentLoop.result.fail",
  unknown: "agentLoop.result.unknown",
};

const FACTORY_STATION_LABEL_KEYS = {
  intake: "agentLoop.factory.stationLabels.intake",
  design: "agentLoop.factory.stationLabels.design",
  implement: "agentLoop.factory.stationLabels.implement",
  verify: "agentLoop.factory.stationLabels.verify",
  land: "agentLoop.factory.stationLabels.land",
  deploy: "agentLoop.factory.stationLabels.deploy",
};

const FACTORY_PHASE_LABEL_KEYS: Record<string, string> = {
  intake: "agentLoop.factory.phaseLabels.intake",
  prep: "agentLoop.factory.phaseLabels.prep",
  design: "agentLoop.factory.phaseLabels.design",
  implement: "agentLoop.factory.phaseLabels.implement",
  verify: "agentLoop.factory.phaseLabels.verify",
  land: "agentLoop.factory.phaseLabels.land",
  deploy: "agentLoop.factory.phaseLabels.deploy",
  unknown: "agentLoop.factory.phaseLabels.unknown",
};

const FACTORY_ATTENTION_LABEL_KEYS = {
  approval_required: "agentLoop.factory.attentionKinds.approvalRequired",
  paused: "agentLoop.factory.attentionKinds.paused",
  failed: "agentLoop.factory.attentionKinds.failed",
  quarantined: "agentLoop.factory.attentionKinds.quarantined",
  lander_stale: "agentLoop.factory.attentionKinds.landerStale",
};

const FACTORY_ELAPSED_UNIT_KEYS = {
  seconds: "agentLoop.factory.elapsedUnits.seconds",
  minutes: "agentLoop.factory.elapsedUnits.minutes",
  hours: "agentLoop.factory.elapsedUnits.hours",
  days: "agentLoop.factory.elapsedUnits.days",
};

function laneLabel(t: ReturnType<typeof useTranslations>, lane: AgentLaneKey): string {
  return t(LANE_LABEL_KEYS[lane] ?? "agentLoop.laneLabels.orchestrator");
}

function statusLabel(t: ReturnType<typeof useTranslations>, status: LaneStatus): string {
  return t(STATUS_LABEL_KEYS[status] ?? "agentLoop.status.unknown");
}

function resultLabel(t: ReturnType<typeof useTranslations>, result: LaneResult): string {
  return t(RESULT_LABEL_KEYS[result] ?? "agentLoop.result.unknown");
}

function resultVariant(result: LaneResult): "default" | "destructive" | "secondary" {
  return result === "fail" ? "destructive" : result === "pass" ? "default" : "secondary";
}

function factoryStationLabel(t: ReturnType<typeof useTranslations>, key: FactoryStationKey): string {
  return t(FACTORY_STATION_LABEL_KEYS[key] ?? "agentLoop.factory.stationLabels.intake");
}

function factoryPhaseLabel(t: ReturnType<typeof useTranslations>, phase: string): string {
  const key = FACTORY_PHASE_LABEL_KEYS[phase];
  return key ? t(key) : phase;
}

function factoryAttentionLabel(t: ReturnType<typeof useTranslations>, kind: FactoryAttentionKind): string {
  return t(FACTORY_ATTENTION_LABEL_KEYS[kind] ?? "agentLoop.factory.attentionKinds.failed");
}

function formatElapsed(ms: number, t: ReturnType<typeof useTranslations>): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  if (totalSeconds < 60) return t(FACTORY_ELAPSED_UNIT_KEYS.seconds, { value: totalSeconds });
  const totalMinutes = Math.floor(totalSeconds / 60);
  if (totalMinutes < 60) return t(FACTORY_ELAPSED_UNIT_KEYS.minutes, { value: totalMinutes });
  const totalHours = Math.floor(totalMinutes / 60);
  if (totalHours < 48) return t(FACTORY_ELAPSED_UNIT_KEYS.hours, { value: totalHours });
  return t(FACTORY_ELAPSED_UNIT_KEYS.days, { value: Math.floor(totalHours / 24) });
}

function formatCostAmount(locale: string, amount: number, currency: string): string {
  try {
    return new Intl.NumberFormat(locale, { style: "currency", currency }).format(amount);
  } catch {
    return `${amount} ${currency}`;
  }
}

function PanelSkeleton() {
  return (
    <div className="space-y-6" aria-busy="true">
      <Skeleton className="h-28" />
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {[0, 1, 2, 3, 4].map((index) => (
          <Skeleton key={index} className="h-36" />
        ))}
      </div>
    </div>
  );
}

function LaneCard({ lane }: { lane: AgentLane }) {
  const t = useTranslations("Superadmin");
  const locale = useLocale();
  const Icon = LANE_ICONS[lane.lane] ?? Activity;
  const lastAt = formatDateTime(lane.lastAt ?? undefined, locale);
  const active = lane.status === "running";

  return (
    <Card>
      <CardHeader className="flex flex-row items-start justify-between gap-3 space-y-0 pb-2">
        <div className="flex items-center gap-2">
          <Icon className="h-5 w-5 shrink-0 text-primary" aria-hidden="true" />
          <CardTitle className="text-base">{laneLabel(t, lane.lane)}</CardTitle>
        </div>
        <Badge variant={resultVariant(lane.lastResult)}>{resultLabel(t, lane.lastResult)}</Badge>
      </CardHeader>
      <CardContent className="space-y-2 text-sm">
        <div className="flex flex-wrap items-center gap-2">
          <span
            aria-hidden="true"
            className={cn("h-2 w-2 rounded-full", active ? "bg-primary" : "bg-muted-foreground/40")}
          />
          <span className="font-medium">{statusLabel(t, lane.status)}</span>
          {lane.stale && lane.status !== "running" ? (
            <Badge variant="outline">{t("agentLoop.stale")}</Badge>
          ) : null}
        </div>
        <p className="text-muted-foreground">{lane.detail ?? t("agentLoop.never")}</p>
        <p className="text-xs text-muted-foreground">
          {lastAt ? t("agentLoop.lastSeen", { time: lastAt }) : t("agentLoop.never")}
        </p>
      </CardContent>
    </Card>
  );
}

function TimelineRow({ entry }: { entry: TimelineEntry }) {
  const t = useTranslations("Superadmin");
  const locale = useLocale();
  const time = formatDateTime(entry.at, locale, { timeStyle: "short" });
  return (
    <li className="flex flex-wrap items-start gap-x-3 gap-y-1 border-b py-2 text-sm last:border-b-0">
      <span className="w-24 shrink-0 text-xs text-muted-foreground">{time ?? entry.at}</span>
      <span className="font-medium">{laneLabel(t, entry.lane)}</span>
      <span className="min-w-0 flex-1 break-words">{entry.summary}</span>
      <Badge variant={resultVariant(entry.result)}>{resultLabel(t, entry.result)}</Badge>
    </li>
  );
}

function QueueRow({ item }: { item: QueueItem }) {
  const t = useTranslations("Superadmin");
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b py-2 text-sm last:border-b-0">
      <span className="w-8 shrink-0 text-xs text-muted-foreground">{item.order}</span>
      <span className="font-medium">{item.feature}</span>
      <Badge variant="secondary">{item.phase}</Badge>
      <Badge variant="outline">{item.priority}</Badge>
      {item.next ? <Badge>{t("agentLoop.nextUp")}</Badge> : null}
      {item.blocker ? (
        <span className="text-xs text-destructive">{t("agentLoop.blocked")}: {item.blocker}</span>
      ) : null}
      {item.next ? null : <span className="ms-auto text-xs text-muted-foreground">{item.state}</span>}
    </li>
  );
}

function MetricCard({ metric }: { metric: AgentMetric }) {
  const t = useTranslations("Superadmin");
  const locale = useLocale();
  const observed = formatDateTime(metric.observedAt ?? undefined, locale);
  const known = typeof metric.value === "number";
  return (
    <Card>
      <CardContent className="space-y-1 pt-6">
        <div className="flex items-center justify-between gap-2">
          <p className="text-sm text-muted-foreground">{metric.key}</p>
          {metric.partial ? <Badge variant="secondary">{t("agentLoop.metricPartial")}</Badge> : null}
        </div>
        <p className="text-2xl font-bold">
          {known ? `${metric.value} ${metric.unit}` : t("agentLoop.metricUnknown")}
        </p>
        <p className="text-xs text-muted-foreground">
          {t("agentLoop.metricSource", { source: metric.source })}
          {observed ? ` · ${observed}` : ""}
        </p>
      </CardContent>
    </Card>
  );
}

function FactoryItemRow({ item }: { item: FactoryItem }) {
  const t = useTranslations("Superadmin");
  const elapsed =
    item.elapsedMs === null
      ? t("agentLoop.factory.elapsedUnknown")
      : formatElapsed(item.elapsedMs, t);

  return (
    <li className="space-y-1 border-b pb-2 text-sm last:border-b-0 last:pb-0">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium">{item.feature}</span>
        <Badge variant={item.running ? "default" : "secondary"}>
          {item.running ? t("agentLoop.factory.running") : t("agentLoop.factory.queued")}
        </Badge>
        <Badge variant="outline">{factoryPhaseLabel(t, item.phase)}</Badge>
        <span className="ms-auto text-xs text-muted-foreground">
          {t("agentLoop.factory.elapsed", { duration: elapsed })}
        </span>
      </div>
      {item.worker ? (
        <p className="text-xs text-muted-foreground">
          {t("agentLoop.factory.worker", { worker: item.worker })}
        </p>
      ) : null}
      {item.reason ? (
        <p className="text-xs text-muted-foreground">
          {t("agentLoop.factory.reason", { reason: item.reason })}
        </p>
      ) : null}
    </li>
  );
}

function FactoryStationCard({ station }: { station: FactoryStation }) {
  const t = useTranslations("Superadmin");
  return (
    <Card className="h-full">
      <CardHeader className="flex flex-row items-center justify-between gap-2 space-y-0 pb-2">
        <CardTitle className="text-base">{factoryStationLabel(t, station.key)}</CardTitle>
        <Badge variant="secondary">{station.items.length}</Badge>
      </CardHeader>
      <CardContent className="space-y-2 text-sm">
        {station.items.length === 0 ? (
          <p className="text-muted-foreground">{t("agentLoop.factory.stationEmpty")}</p>
        ) : (
          <ul className="space-y-3">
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
  const t = useTranslations("Superadmin");
  const locale = useLocale();
  const unavailable = t("agentLoop.factory.health.unavailable");
  const stats = [
    {
      key: "throughput",
      label: t("agentLoop.factory.health.throughput"),
      value: health.throughput === null ? unavailable : String(health.throughput),
    },
    {
      key: "medianCycle",
      label: t("agentLoop.factory.health.medianCycle"),
      value: health.medianCycleMs === null ? unavailable : formatElapsed(health.medianCycleMs, t),
    },
    {
      key: "retries",
      label: t("agentLoop.factory.health.retries"),
      value: health.retries === null ? unavailable : String(health.retries),
    },
    {
      key: "failures",
      label: t("agentLoop.factory.health.failures"),
      value: health.failures === null ? unavailable : String(health.failures),
    },
    {
      key: "sampleSize",
      label: t("agentLoop.factory.health.sampleSize"),
      value: health.sampleSize === null ? unavailable : String(health.sampleSize),
    },
  ];
  const costAmount =
    health.cost.status === "available" && typeof health.cost.amount === "number"
      ? formatCostAmount(locale, health.cost.amount, health.cost.currency ?? "USD")
      : null;

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-base">{t("agentLoop.factory.health.title")}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <dl className="grid grid-cols-2 gap-4 text-start text-sm sm:grid-cols-3 lg:grid-cols-5">
          {stats.map((stat) => (
            <div key={stat.key}>
              <dt className="text-xs text-muted-foreground">{stat.label}</dt>
              <dd className="font-medium">{stat.value}</dd>
            </div>
          ))}
        </dl>
        <div className="border-t pt-3 text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs text-muted-foreground">{t("agentLoop.factory.health.cost")}</span>
            {costAmount !== null ? (
              <span className="font-medium">{costAmount}</span>
            ) : (
              <Badge variant="secondary">{unavailable}</Badge>
            )}
          </div>
          {costAmount !== null ? (
            <p className="mt-1 text-xs text-muted-foreground">
              {t("agentLoop.factory.health.costCoverage", {
                count: health.cost.coverage.attributedFeatures,
                note: health.cost.coverage.note,
              })}
            </p>
          ) : null}
        </div>
      </CardContent>
    </Card>
  );
}

function FactorySection({ factory }: { factory: FactoryView }) {
  const t = useTranslations("Superadmin");
  const locale = useLocale();
  const refreshed = formatDateTime(factory.refreshedAt, locale, { timeStyle: "short" });

  return (
    <section className="space-y-3" aria-labelledby="agent-loop-factory">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="space-y-1 text-start">
          <h2 id="agent-loop-factory" className="flex items-center gap-2 text-lg font-semibold">
            <Factory className="h-5 w-5 shrink-0 text-primary" aria-hidden="true" />
            {t("agentLoop.factory.title")}
          </h2>
          <p className="text-sm text-muted-foreground">{t("agentLoop.factory.subtitle")}</p>
        </div>
        <p className="text-xs text-muted-foreground">
          {t("agentLoop.factory.refreshedAt", { time: refreshed ?? "" })}
        </p>
      </div>

      {factory.attention.length > 0 ? (
        <div role="alert" className="rounded-lg border border-destructive/40 bg-destructive/10 p-4 text-sm">
          <div className="flex items-center gap-2">
            <AlertTriangle className="h-5 w-5 shrink-0 text-destructive" aria-hidden="true" />
            <p className="font-medium">{t("agentLoop.factory.attentionTitle")}</p>
          </div>
          <ul className="mt-2 space-y-2 text-start">
            {factory.attention.map((item, index) => (
              <li
                key={`${item.kind}-${item.feature ?? "none"}-${index}`}
                className="flex flex-wrap items-start gap-2"
              >
                <Badge variant="destructive">{factoryAttentionLabel(t, item.kind)}</Badge>
                {item.feature ? <span className="font-medium">{item.feature}</span> : null}
                <span className="min-w-0 flex-1 break-words text-muted-foreground">{item.reason}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {factory.empty ? (
        <p className="text-sm text-muted-foreground">{t("agentLoop.factory.empty")}</p>
      ) : null}

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
        {factory.stations.map((station) => (
          <FactoryStationCard key={station.key} station={station} />
        ))}
      </div>

      {!factory.intake.available ? (
        <p className="text-xs text-muted-foreground">
          {t("agentLoop.factory.intakeUnavailable", { note: factory.intake.note })}
        </p>
      ) : null}

      <FactoryHealthCard health={factory.health} />
    </section>
  );
}

function controlLabel(t: ReturnType<typeof useTranslations>, key: ControlKey): string {
  switch (key) {
    case "orchestrator-pause":
      return t("agentLoop.controls.pause");
    case "orchestrator-resume":
      return t("agentLoop.controls.resume");
    case "feedback-kill":
      return t("agentLoop.controls.kill");
    default:
      return t("agentLoop.controls.unkill");
  }
}

function controlIcon(key: ControlKey) {
  return key === "orchestrator-pause" ? Pause : key === "orchestrator-resume" ? Play : ShieldAlert;
}

function orchestratorStatusVariant(status: OrchestratorSummary["status"]): "default" | "destructive" | "secondary" {
  if (status === "paused") return "destructive";
  if (status === "running") return "default";
  return "secondary";
}

function renderControlIcon(controlKey: ControlKey) {
  const Icon = controlIcon(controlKey);
  return <Icon className="me-2 h-4 w-4" aria-hidden="true" />;
}

export function AgentLoopPanel() {
  const t = useTranslations("Superadmin");
  const locale = useLocale();
  const [data, setData] = useState<AgentLoopResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<ControlKey | null>(null);

  const load = useCallback(
    async (background = false) => {
      if (!background) setLoading(true);
      try {
        const response = await fetch("/api/admin/agent-loop", { cache: "no-store" });
        const payload = (await response.json()) as AgentLoopResponse & { error?: string };
        if (!response.ok) throw new Error(payload.error || t("agentLoop.loadFailed"));
        setData(payload);
        setError(null);
      } catch (caught) {
        setError(caught instanceof Error ? caught.message : t("agentLoop.loadFailed"));
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [t],
  );

  useEffect(() => {
    const initial = window.setTimeout(() => {
      void load(false);
    }, 0);
    const stopPolling = startVisibilityPoll({ intervalMs: POLL_INTERVAL_MS, poll: () => load(true) });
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
        control.key === "orchestrator-pause" ? t("agentLoop.confirmPause") : t("agentLoop.confirmKill"),
      );
      if (!confirmed) return;
    }
    setBusy(control.key);
    try {
      const response = await fetch("/api/admin/agent-loop/actions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: control.key }),
      });
      const payload = (await response.json()) as { error?: string };
      if (!response.ok) throw new Error(payload.error || t("agentLoop.actionFailed"));
      toast.success(t("agentLoop.actionOk"));
      await load(true);
    } catch (caught) {
      toast.error(caught instanceof Error ? caught.message : t("agentLoop.actionFailed"));
    } finally {
      setBusy(null);
    }
  };

  if (loading && !data) return <PanelSkeleton />;
  if (!data) return <StateError error={error ?? t("agentLoop.loadFailed")} retry={() => void load(false)} />;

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
    <div className="space-y-6">
      {data.limitation ? (
        <div
          role="status"
          className="flex items-start gap-3 rounded-lg border border-amber-500/40 bg-amber-500/10 p-4 text-sm"
        >
          <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-600" aria-hidden="true" />
          <div className="space-y-1">
            <p className="font-medium">{t("agentLoop.limitationTitle")}</p>
            <p className="text-muted-foreground">{t("agentLoop.limitationBody")}</p>
          </div>
        </div>
      ) : null}

      {data.localArtifactsAvailable && runLoopLane ? (
        <div
          role="status"
          className="flex flex-wrap items-center gap-x-6 gap-y-2 rounded-lg border bg-muted/30 p-4 text-sm"
        >
          <div className="flex flex-wrap items-center gap-2">
            <span
              className={cn("h-2.5 w-2.5 rounded-full", loopRunning ? "bg-emerald-500" : "bg-amber-500")}
              aria-hidden="true"
            />
            <span className="font-medium">{t("agentLoop.loopStatus.title")}</span>
            <Badge variant={loopRunning ? "default" : "secondary"}>
              {loopRunning ? t("agentLoop.loopStatus.running") : t("agentLoop.loopStatus.stopped")}
            </Badge>
            <span className="text-muted-foreground">
              {loopRunning
                ? t("agentLoop.loopStatus.runningDetail", {
                    time: runLoopLane.lastAt
                      ? (formatDateTime(runLoopLane.lastAt, locale, { timeStyle: "short" }) ?? "")
                      : t("agentLoop.verdict.unknownActivity"),
                  })
                : t("agentLoop.loopStatus.stoppedDetail")}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium">{t("agentLoop.loopStatus.queueTitle")}</span>
            <Badge
              variant={
                data.orchestrator.paused
                  ? "destructive"
                  : data.orchestrator.activeCount > 0
                    ? "default"
                    : "secondary"
              }
            >
              {data.orchestrator.paused
                ? t("agentLoop.loopStatus.paused")
                : data.orchestrator.activeCount > 0
                  ? t("agentLoop.loopStatus.queueActive", {
                      active: data.orchestrator.activeCount,
                      queued: data.orchestrator.queuedCount,
                    })
                  : t("agentLoop.loopStatus.queueIdle")}
            </Badge>
            {data.orchestrator.paused && data.orchestrator.detail ? (
              <span className="text-muted-foreground">{data.orchestrator.detail}</span>
            ) : queueStalled ? (
              <span className="text-muted-foreground">
                {t("agentLoop.loopStatus.queueStalled", { queued: data.orchestrator.queuedCount })}
              </span>
            ) : null}
          </div>
        </div>
      ) : null}

      <Card>
        <CardContent className="flex flex-wrap items-start justify-between gap-4 pt-6">
          <div className="space-y-1">
            <p className="text-sm text-muted-foreground">{t("agentLoop.verdict.label")}</p>
            <div className="flex items-center gap-2">
              <CheckCircle2 className="h-5 w-5 text-primary" aria-hidden="true" />
              <Badge variant={overallVariant}>{t(`agentLoop.verdict.${overall}`)}</Badge>
            </div>
            <p className="text-sm text-muted-foreground">{data.verdict.reason}</p>
          </div>
          <div className="space-y-1">
            <p className="text-sm text-muted-foreground">{t("agentLoop.verdict.activity")}</p>
            <p className="font-medium">
              {data.verdict.currentActivity === "idle"
                ? t("agentLoop.verdict.idle")
                : data.verdict.currentActivity === "unknown"
                  ? t("agentLoop.verdict.unknownActivity")
                  : data.verdict.currentActivity}
            </p>
          </div>
          <div className="flex items-center gap-3">
            <p className="text-sm text-muted-foreground">
              {t("agentLoop.lastUpdated", {
                time: formatDateTime(data.generatedAt, locale, { timeStyle: "short" }) ?? "",
              })}
            </p>
            <Button variant="outline" size="sm" onClick={refresh} disabled={refreshing}>
              <RefreshCw className={cn("me-2 h-4 w-4", refreshing && "animate-spin")} aria-hidden="true" />
              {t("agentLoop.refresh")}
            </Button>
          </div>
        </CardContent>
      </Card>

      {error ? <StateError error={error} retry={() => void load(false)} /> : null}

      <Card>
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 space-y-0 pb-2">
          <CardTitle className="flex items-center gap-2 text-base">
            <ListOrdered className="h-5 w-5 shrink-0 text-primary" aria-hidden="true" />
            {t("agentLoop.orchestrator.title")}
          </CardTitle>
          {data.localArtifactsAvailable ? (
            <div className="flex items-center gap-2">
              <span className="text-xs text-muted-foreground">
                {t("agentLoop.orchestrator.statusLabel")}
              </span>
              <Badge variant={orchestratorStatusVariant(data.orchestrator.status)}>
                {t(`agentLoop.orchestrator.${data.orchestrator.status}`)}
              </Badge>
            </div>
          ) : null}
        </CardHeader>
        <CardContent className="space-y-3 text-sm">
          {!data.localArtifactsAvailable ? (
            <p className="text-muted-foreground">{t("agentLoop.orchestrator.stateUnavailable")}</p>
          ) : (
            <>
              <dl className="grid gap-4 text-start sm:grid-cols-3">
                <div>
                  <dt className="text-xs text-muted-foreground">{t("agentLoop.orchestrator.active")}</dt>
                  <dd className="font-medium">{data.orchestrator.activeCount}</dd>
                </div>
                <div>
                  <dt className="text-xs text-muted-foreground">{t("agentLoop.orchestrator.queued")}</dt>
                  <dd className="font-medium">{data.orchestrator.queuedCount}</dd>
                </div>
                <div>
                  <dt className="text-xs text-muted-foreground">{t("agentLoop.orchestrator.nextFeature")}</dt>
                  <dd className="font-medium">
                    {data.orchestrator.nextFeature ?? t("agentLoop.orchestrator.none")}
                  </dd>
                </div>
              </dl>

              {data.orchestrator.paused ? (
                <div
                  role="status"
                  className="space-y-1 rounded-lg border border-destructive/40 bg-destructive/10 p-3"
                >
                  <div className="flex items-start gap-2">
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-destructive" aria-hidden="true" />
                    <p className="font-medium">
                      {t("agentLoop.orchestrator.pausedDetail", {
                        detail:
                          data.orchestrator.detail ??
                          data.orchestrator.reason ??
                          t("agentLoop.orchestrator.unknown"),
                      })}
                    </p>
                  </div>
                  {data.orchestrator.reason ? (
                    <p className="text-xs text-muted-foreground">
                      {t("agentLoop.orchestrator.pausedCode", { reason: data.orchestrator.reason })}
                    </p>
                  ) : null}
                  {data.orchestrator.since ? (
                    <p className="text-xs text-muted-foreground">
                      {t("agentLoop.orchestrator.since", {
                        time:
                          formatDateTime(data.orchestrator.since, locale, { timeStyle: "short" }) ?? "",
                      })}
                    </p>
                  ) : null}
                </div>
              ) : null}

              {orchestratorControl ? (
                <div className="flex flex-col items-start gap-1">
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={!orchestratorControl.available || busy === orchestratorControl.key}
                    onClick={() => void runControl(orchestratorControl)}
                  >
                    {renderControlIcon(orchestratorControl.key)}
                    {controlLabel(t, orchestratorControl.key)}
                  </Button>
                  {!orchestratorControl.available && orchestratorControl.reason ? (
                    <p className="max-w-56 text-xs text-muted-foreground">
                      {t("agentLoop.controlsUnavailable", { reason: orchestratorControl.reason })}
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
          <CardContent className="flex flex-col items-center gap-3 py-12 text-center">
            <Activity className="h-10 w-10 text-muted-foreground" aria-hidden="true" />
            <p className="font-medium">{t("agentLoop.empty")}</p>
            <p className="max-w-md text-sm text-muted-foreground">{t("agentLoop.emptyHint")}</p>
          </CardContent>
        </Card>
      ) : (
        <>
          <FactorySection factory={data.factory} />

          <section className="space-y-3" aria-labelledby="agent-loop-lanes">
            <h2 id="agent-loop-lanes" className="text-lg font-semibold">
              {t("agentLoop.lanesTitle")}
            </h2>
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {data.lanes.map((lane) => (
                <LaneCard key={lane.lane} lane={lane} />
              ))}
            </div>
          </section>

          <div className="grid gap-6 lg:grid-cols-2">
            <section className="space-y-3" aria-labelledby="agent-loop-timeline">
              <h2 id="agent-loop-timeline" className="text-lg font-semibold">
                {t("agentLoop.timelineTitle")}
              </h2>
              <Card>
                <CardContent className="pt-6">
                  {data.timeline.length === 0 ? (
                    <p className="text-sm text-muted-foreground">{t("agentLoop.timelineEmpty")}</p>
                  ) : (
                    <ul>
                      {data.timeline.map((entry, index) => (
                        <TimelineRow key={`${entry.at}-${index}`} entry={entry} />
                      ))}
                    </ul>
                  )}
                </CardContent>
              </Card>
            </section>

            <section className="space-y-3" aria-labelledby="agent-loop-queue">
              <h2 id="agent-loop-queue" className="text-lg font-semibold">
                {t("agentLoop.queueTitle")}
              </h2>
              <Card>
                <CardContent className="pt-6">
                  {data.queue.length === 0 ? (
                    <p className="text-sm text-muted-foreground">{t("agentLoop.queueEmpty")}</p>
                  ) : (
                    <ul>
                      {data.queue.map((item) => (
                        <QueueRow key={item.id} item={item} />
                      ))}
                    </ul>
                  )}
                </CardContent>
              </Card>
            </section>
          </div>

          <section className="space-y-3" aria-labelledby="agent-loop-metrics">
            <h2 id="agent-loop-metrics" className="text-lg font-semibold">
              {t("agentLoop.metricsTitle")}
            </h2>
            {data.metrics.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t("agentLoop.metricUnknown")}</p>
            ) : (
              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                {data.metrics.map((metric) => (
                  <MetricCard key={metric.key} metric={metric} />
                ))}
              </div>
            )}
          </section>

          <section className="space-y-3" aria-labelledby="agent-loop-controls">
            <h2 id="agent-loop-controls" className="text-lg font-semibold">
              {t("agentLoop.controlsTitle")}
            </h2>
            <div className="flex flex-wrap gap-2">
              {feedbackControls.map((control) => {
                const Icon = controlIcon(control.key);
                return (
                  <div key={control.key} className="flex flex-col gap-1">
                    <Button
                      variant={control.key.endsWith("kill") ? "destructive" : "outline"}
                      size="sm"
                      disabled={!control.available || busy === control.key}
                      onClick={() => void runControl(control)}
                    >
                      <Icon className="me-2 h-4 w-4" aria-hidden="true" />
                      {controlLabel(t, control.key)}
                    </Button>
                    {!control.available && control.reason ? (
                      <p className="max-w-56 text-xs text-muted-foreground">
                        {t("agentLoop.controlsUnavailable", { reason: control.reason })}
                      </p>
                    ) : null}
                  </div>
                );
              })}
            </div>
          </section>
        </>
      )}
    </div>
  );
}
