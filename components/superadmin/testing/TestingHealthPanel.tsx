"use client";

import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, PlayCircle, RefreshCw } from "lucide-react";
import { useTranslations, useLocale } from "next-intl";
import { StateError } from "@/components/superadmin/StateError";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import type { TestingHealthResponse } from "@/lib/testing-health";
import { formatDateTime } from "@/lib/format-date";
import { startVisibilityPoll } from "@/lib/visibility-poll";
import { LayerCard } from "./LayerCard";

// F-384 (PR-I-07): 30 s refresh only while the tab is visible. A hidden tab
// cancels its timer and refreshes once when it becomes visible again.
const POLL_INTERVAL_MS = 30_000;

function SummaryStat({ label, value }: { label: string; value: string | number }) {
  return (
    <Card>
      <CardContent className="pt-6">
        <p className="text-sm text-muted-foreground">{label}</p>
        <p className="text-2xl font-bold">{value}</p>
      </CardContent>
    </Card>
  );
}

function PanelSkeleton() {
  return (
    <div className="space-y-6" aria-busy="true">
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {[0, 1, 2, 3].map((index) => (
          <Skeleton key={index} className="h-24" />
        ))}
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        {[0, 1, 2, 3, 4].map((index) => (
          <Skeleton key={index} className="h-40" />
        ))}
      </div>
    </div>
  );
}

/**
 * Superadmin Testing health panel. Owns the fetch of
 * `/api/admin/testing-health` and renders the five UI states: loading
 * skeletons, error + Retry, empty-with-CTA, ideal/partial layer cards, and the
 * deployed "local telemetry unavailable" limitation banner.
 */
export function TestingHealthPanel() {
  const t = useTranslations("Superadmin");
  const locale = useLocale();
  const [data, setData] = useState<TestingHealthResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(
    async (background = false) => {
      if (!background) setLoading(true);
      try {
        const response = await fetch("/api/admin/testing-health", { cache: "no-store" });
        const payload = (await response.json()) as TestingHealthResponse & { error?: string };
        if (!response.ok) throw new Error(payload.error || t("testingHealth.loadFailed"));
        setData(payload);
        setError(null);
      } catch (caught) {
        setError(caught instanceof Error ? caught.message : t("testingHealth.loadFailed"));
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
    const stopPolling = startVisibilityPoll({
      intervalMs: POLL_INTERVAL_MS,
      poll: () => load(true),
    });
    return () => {
      stopPolling();
      window.clearTimeout(initial);
    };
  }, [load]);

  const refresh = () => {
    setRefreshing(true);
    void load(true);
  };

  if (loading && !data) return <PanelSkeleton />;

  if (!data) {
    return <StateError error={error ?? t("testingHealth.loadFailed")} retry={() => void load(false)} />;
  }

  const { summary } = data;
  const isEmpty =
    data.localArtifactsAvailable && summary.layersWithData === 0 && summary.runningCount === 0;
  const isPartial = data.localArtifactsAvailable && summary.layersWithData < summary.layersTotal;

  return (
    <div className="space-y-6">
      {!data.localArtifactsAvailable ? (
        <div
          role="status"
          className="flex items-start gap-3 rounded-lg border border-amber-500/40 bg-amber-500/10 p-4 text-sm"
        >
          <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-600" aria-hidden="true" />
          <div className="space-y-1">
            <p className="font-medium">{t("testingHealth.limitationTitle")}</p>
            <p className="text-muted-foreground">{t("testingHealth.limitationBody")}</p>
          </div>
        </div>
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-muted-foreground">
          {t("testingHealth.lastUpdated", {
            time: formatDateTime(data.generatedAt, locale, { timeStyle: "short" }) ?? "",
          })}
        </p>
        <Button variant="outline" size="sm" onClick={refresh} disabled={refreshing}>
          <RefreshCw className={refreshing ? "me-2 h-4 w-4 animate-spin" : "me-2 h-4 w-4"} aria-hidden="true" />
          {t("testingHealth.refresh")}
        </Button>
      </div>

      {error ? <StateError error={error} retry={() => void load(false)} /> : null}

      {isEmpty ? (
        <Card>
          <CardContent className="flex flex-col items-center gap-3 py-12 text-center">
            <PlayCircle className="h-10 w-10 text-muted-foreground" aria-hidden="true" />
            <p className="font-medium">{t("testingHealth.empty")}</p>
            <p className="max-w-md text-sm text-muted-foreground">{t("testingHealth.emptyHint")}</p>
            <Button onClick={refresh} disabled={refreshing}>
              <PlayCircle className="me-2 h-4 w-4" aria-hidden="true" />
              {t("testingHealth.runTesting")}
            </Button>
          </CardContent>
        </Card>
      ) : (
        <>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <SummaryStat
              label={t("testingHealth.summaryLayers")}
              value={`${summary.layersWithData}/${summary.layersTotal}`}
            />
            <SummaryStat label={t("testingHealth.summaryRunning")} value={summary.runningCount} />
            <SummaryStat label={t("testingHealth.summaryFailures")} value={summary.lastFailCount} />
            <SummaryStat label={t("testingHealth.summaryAttention")} value={summary.attention.length} />
          </div>
          {isPartial ? (
            <p className="text-sm text-muted-foreground" role="status">
              {t("testingHealth.partialHint")}
            </p>
          ) : null}
          <div className="grid gap-4 lg:grid-cols-2">
            {data.layers.map((layer) => (
              <LayerCard key={layer.layer} layer={layer} />
            ))}
          </div>
        </>
      )}
    </div>
  );
}
