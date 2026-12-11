"use client";

import { useCallback, useEffect, useState } from "react";
import { Button, Card, CardContent, Icon, Skeleton } from "@/components/console/primitives";
import { S } from "@/components/console/strings";
import { consoleFetch, readJson, startVisibilityPoll } from "@/components/console/api";
import { formatDateTime } from "@/lib/console-format";
import type { TestingHealthResponse } from "@/lib/testing-health";
import { LayerCard } from "./LayerCard";

const POLL_INTERVAL_MS = 30_000;

function SummaryStat({ label, value }: { label: string; value: string | number }) {
  return (
    <div className="c-stat">
      <p>{label}</p>
      <p>{value}</p>
    </div>
  );
}

export function TestingHealthPanel({ token }: { token: string }) {
  const t = S.testingHealth;
  const [data, setData] = useState<TestingHealthResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(
    async (background = false) => {
      if (!background) setLoading(true);
      try {
        const response = await consoleFetch(token, "/api/console/testing-health");
        const payload = await readJson<TestingHealthResponse>(response);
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

  if (loading && !data) {
    return (
      <div className="c-stack" aria-busy="true">
        <div className="c-grid c-grid--4">
          {[0, 1, 2, 3].map((index) => (
            <Skeleton key={index} className="c-skeleton" />
          ))}
        </div>
        <div className="c-grid c-grid--2">
          {[0, 1, 2, 3, 4].map((index) => (
            <Skeleton key={index} className="c-skeleton" />
          ))}
        </div>
      </div>
    );
  }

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

  const { summary } = data;
  const isEmpty = data.localArtifactsAvailable && summary.layersWithData === 0 && summary.runningCount === 0;
  const isPartial = data.localArtifactsAvailable && summary.layersWithData < summary.layersTotal;

  return (
    <div className="c-stack">
      {!data.localArtifactsAvailable ? (
        <div className="c-alert c-alert--amber" role="status">
          <Icon name="alert" />
          <div>
            <p style={{ fontWeight: 600 }}>{t.limitationTitle}</p>
            <p className="c-small">{t.limitationBody}</p>
          </div>
        </div>
      ) : null}

      <div className="c-spread">
        <p className="c-small c-muted" style={{ margin: 0 }}>
          {t.lastUpdated.replace("{time}", formatDateTime(data.generatedAt) ?? "")}
        </p>
        <Button variant="outline" size="sm" onClick={refresh} disabled={refreshing}>
          <Icon name="refresh" className={refreshing ? "c-spin" : undefined} />
          {t.refresh}
        </Button>
      </div>

      {error ? (
        <div className="c-alert c-alert--danger" role="alert">
          <Icon name="alert" />
          <p>{error}</p>
        </div>
      ) : null}

      {isEmpty ? (
        <Card>
          <CardContent className="c-stack" style={{ alignItems: "center", textAlign: "center", padding: "40px 16px" }}>
            <Icon name="play" />
            <p style={{ margin: 0, fontWeight: 500 }}>{t.empty}</p>
            <p className="c-small c-muted" style={{ margin: 0 }}>
              {t.emptyHint}
            </p>
            <Button onClick={refresh} disabled={refreshing}>
              <Icon name="play" />
              {t.runTesting}
            </Button>
          </CardContent>
        </Card>
      ) : (
        <>
          <div className="c-grid c-grid--4">
            <SummaryStat label={t.summaryLayers} value={`${summary.layersWithData}/${summary.layersTotal}`} />
            <SummaryStat label={t.summaryRunning} value={summary.runningCount} />
            <SummaryStat label={t.summaryFailures} value={summary.lastFailCount} />
            <SummaryStat label={t.summaryAttention} value={summary.attention.length} />
          </div>
          {isPartial ? (
            <p className="c-small c-muted" role="status" style={{ margin: 0 }}>
              {t.partialHint}
            </p>
          ) : null}
          <div className="c-grid c-grid--2">
            {data.layers.map((layer) => (
              <LayerCard key={layer.layer} layer={layer} />
            ))}
          </div>
        </>
      )}
    </div>
  );
}
