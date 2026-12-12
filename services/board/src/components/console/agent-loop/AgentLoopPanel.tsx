"use client";

/* Agent loop control center (F-136, extended by F-138).
 *
 * Owns the snapshot lifecycle only: load, visibility polling, one in-flight
 * action at a time, and the inline preview result. Every view lives in a
 * co-located module so no single file grows into a monolith.
 */

import { useCallback, useEffect, useState, type KeyboardEvent } from "react";
import { Icon } from "@/components/console/primitives";
import { S } from "@/components/console/strings";
import { toast } from "@/components/console/toast";
import { consoleFetch, readJson, startVisibilityPoll } from "@/components/console/api";
import type { AgentLoopResponse, HealView } from "@/lib/agent-loop";
import { actionKey, postAgentLoopAction, type AgentLoopActionKey, type AgentLoopActionResult } from "./actions";
import { EMPTY_PREVIEW_STATE, summarizePreview, type PreviewState } from "./preview";
import { BudgetCard } from "./BudgetCard";
import { FactorySection } from "./FactorySection";
import { HealSection } from "./HealSection";
import { FeedbackControls } from "./FeedbackControls";
import { LanesSection } from "./LanesSection";
import { MetricsSection } from "./MetricsSection";
import { OrchestratorCard } from "./OrchestratorCard";
import { IdleEmptyCard, LoadFailedCard, PanelSkeleton } from "./PanelStates";
import { QueueCard, TimelineCard } from "./TimelineQueueCards";
import { RunActions } from "./RunActions";
import { RunBanner } from "./RunBanner";
import { VerdictCard } from "./VerdictCard";
import type { ActionGate, FeatureActions } from "./types";

const POLL_INTERVAL_MS = 30_000;

/** Defensive fallback when an older API snapshot lacks `heal` (rolling reload). */
const EMPTY_HEAL: HealView = {
  available: false,
  lastRunAt: null,
  openCount: 0,
  blockedCount: 0,
  classifiedCount: 0,
  closedCount: 0,
  readyCount: 0,
  killSwitch: false,
  breakerUntil: null,
  redMain: false,
  errorBudgetFrozen: false,
  consecutiveFailures: 0,
  items: [],
};

/** Success copy per action; controls fall back to the generic confirmation. */
function actionToast(
  action: AgentLoopActionKey,
  feature: string | null,
  runner?: AgentLoopActionResult["runner"],
): string {
  const t = S.agentLoop;
  if (action === "orchestrator-run" && runner) {
    if (runner.reason === "started") return t.actions.runStarted;
    if (runner.reason === "already_running") return t.actions.runAlready;
    if (runner.reason === "no_jobs") return t.actions.runNone;
  }
  if (!feature) return t.actionOk;
  switch (action) {
    case "orchestrator-take":
      return t.actions.takeOk.replace("{feature}", feature);
    case "orchestrator-approve":
      return t.actions.approveOk.replace("{feature}", feature);
    case "orchestrator-requeue":
      return t.actions.requeueOk.replace("{feature}", feature);
    default:
      return t.actionOk;
  }
}

/** Operator writes need local artifacts and autonomy; the pause control reports
 *  both conditions with the provisioned reason, so it is the single source. */
function actionGate(data: AgentLoopResponse): ActionGate {
  const control = data.controls.find((entry) => entry.key === "orchestrator-pause");
  if (!control) return { available: data.localArtifactsAvailable, reason: null };
  return { available: control.available, reason: control.available ? null : control.reason };
}

export function AgentLoopPanel({ onSelectFeature }: { onSelectFeature?: (feature: string) => void }) {
  const t = S.agentLoop;
  const [data, setData] = useState<AgentLoopResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [preview, setPreview] = useState<PreviewState>(EMPTY_PREVIEW_STATE);
  const [tab, setTab] = useState<"dev" | "heal">("dev");

  const load = useCallback(
    async (background = false) => {
      if (!background) setLoading(true);
      try {
        const response = await consoleFetch("/api/console/agent-loop");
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
    [t.loadFailed],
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

  /** One operator write at a time; the route validates the feature id. */
  const runAction = async (action: AgentLoopActionKey, feature?: string | null) => {
    if (busyKey) return;
    setBusyKey(actionKey(action, feature));
    try {
      const response = await postAgentLoopAction(action, feature);
      toast.success(actionToast(action, feature ?? null, response.runner));
      await load(true);
    } catch (caught) {
      toast.error(caught instanceof Error ? caught.message : t.actionFailed);
    } finally {
      setBusyKey(null);
    }
  };

  const runPreview = async () => {
    if (preview.loading) return;
    setPreview({ loading: true, summary: null, error: null });
    try {
      const response = await postAgentLoopAction("orchestrator-preview");
      setPreview({ loading: false, summary: summarizePreview(response.result), error: null });
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : t.actions.previewFailed;
      setPreview({ loading: false, summary: null, error: message });
      toast.error(message);
    }
  };

  if (loading && !data) return <PanelSkeleton />;
  if (!data) return <LoadFailedCard message={error ?? t.loadFailed} onRetry={() => void load(false)} />;

  const idleEmpty =
    data.localArtifactsAvailable &&
    data.lanes.every((lane) => lane.status === "unknown") &&
    data.timeline.length === 0 &&
    data.queue.length === 0;
  const runLoopLane = data.lanes.find((lane) => lane.lane === "run-loop");
  const queueStalled =
    !data.orchestrator.paused && data.orchestrator.activeCount === 0 && data.orchestrator.queuedCount > 0;
  const orchestratorControl = data.controls.find(
    (control) => control.key === (data.orchestrator.paused ? "orchestrator-resume" : "orchestrator-pause"),
  );
  const runControl = data.controls.find((control) => control.key === "orchestrator-run");
  const feedbackControls = data.controls.filter((control) => control.key.startsWith("feedback-"));
  const featureActions: FeatureActions = {
    gate: actionGate(data),
    busyKey,
    onAction: (action, feature) => void runAction(action, feature),
    onSelectFeature,
  };

  /* One snapshot, two loop views (F-168): lanes/timeline are filtered per tab
   * here so the shared cards keep rendering whatever slice they are handed. */
  const heal = data.heal ?? EMPTY_HEAL;
  const devLanes = data.lanes.filter((lane) => lane.lane === "run-loop" || lane.lane === "orchestrator");
  const healLanes = data.lanes.filter(
    (lane) => lane.lane === "heal" || lane.lane === "feedback" || lane.lane === "nightly",
  );
  const devTimeline = data.timeline.filter((entry) => entry.lane === "orchestrator" || entry.lane === "run-loop");
  const healTimeline = data.timeline.filter(
    (entry) => entry.lane === "heal" || entry.lane === "feedback" || entry.lane === "nightly",
  );
  /* Count in-flight non-intake factory station items once each (orchestrator's
   * activeCount already includes queued jobs, so adding queuedCount double-counted). */
  const devCount = data.factory.stations
    .filter((station) => station.key !== "intake")
    .reduce((sum, station) => sum + station.items.length, 0);

  const onTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
    event.preventDefault();
    const next = tab === "dev" ? "heal" : "dev";
    setTab(next);
    document.getElementById(`factory-tab-${next}`)?.focus();
  };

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

      <RunBanner
        enabled={data.enabled}
        runner={data.runner}
        loopLane={runLoopLane}
        orchestrator={data.orchestrator}
        queueStalled={queueStalled}
        local={data.localArtifactsAvailable}
      />

      <VerdictCard data={data} refreshing={refreshing} onRefresh={refresh} />

      {error ? (
        <div className="c-alert c-alert--danger" role="alert">
          <Icon name="alert" />
          <p>{error}</p>
        </div>
      ) : null}

      <div className="c-segtabs" role="tablist" aria-label={t.factoryTabs.label}>
        <button
          type="button"
          role="tab"
          id="factory-tab-dev"
          className="c-segtab"
          aria-selected={tab === "dev"}
          aria-controls="factory-panel-dev"
          tabIndex={tab === "dev" ? 0 : -1}
          onClick={() => setTab("dev")}
          onKeyDown={onTabKeyDown}
        >
          {t.factoryTabs.dev}
          <span className="c-segtab-count">{devCount}</span>
        </button>
        <button
          type="button"
          role="tab"
          id="factory-tab-heal"
          className="c-segtab"
          aria-selected={tab === "heal"}
          aria-controls="factory-panel-heal"
          tabIndex={tab === "heal" ? 0 : -1}
          onClick={() => setTab("heal")}
          onKeyDown={onTabKeyDown}
        >
          {t.factoryTabs.heal}
          <span className={`c-segtab-count${heal.blockedCount > 0 ? " c-segtab-count--danger" : ""}`}>
            {heal.openCount}
          </span>
        </button>
      </div>

      {tab === "dev" ? (
        <div role="tabpanel" id="factory-panel-dev" aria-labelledby="factory-tab-dev" className="c-stack">
          {data.localArtifactsAvailable ? (
            <RunActions
              runControl={runControl}
              control={orchestratorControl}
              busyKey={busyKey}
              onControl={(control) => void runAction(control.key)}
              preview={preview}
              onPreview={() => void runPreview()}
              onSelectFeature={onSelectFeature}
            />
          ) : null}

          <OrchestratorCard data={data} onSelectFeature={onSelectFeature} />

          <BudgetCard budget={data.budget} />

          {idleEmpty ? (
            <IdleEmptyCard />
          ) : (
            <>
              <FactorySection factory={data.factory} actions={featureActions} />

              <LanesSection lanes={devLanes} />

              <div className="c-grid c-grid--2">
                <TimelineCard timeline={devTimeline} />
                <QueueCard queue={data.queue} onSelectFeature={onSelectFeature} />
              </div>
            </>
          )}
        </div>
      ) : (
        <div role="tabpanel" id="factory-panel-heal" aria-labelledby="factory-tab-heal" className="c-stack">
          <HealSection heal={heal} actions={featureActions} />

          <LanesSection lanes={healLanes} />

          <MetricsSection metrics={data.metrics} />

          <FeedbackControls
            controls={feedbackControls}
            busyKey={busyKey}
            onRun={(control) => void runAction(control.key)}
          />

          <TimelineCard timeline={healTimeline} />
        </div>
      )}
    </div>
  );
}
