"use client";

import { useCallback, useEffect, useState } from "react";
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Clock,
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
  LaneResult,
  LaneStatus,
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
              {data.controls.map((control) => {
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
