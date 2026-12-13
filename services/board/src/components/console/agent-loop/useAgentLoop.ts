"use client";

/* Shared agent-loop snapshot & action lifecycle hook (F-173).
 *
 * Single polling loop (30s while visible) shared seamlessly between the
 * separated Dev loop and Heal loop workspaces, with defensive fallbacks
 * for rolling reloads and single-flight action execution.
 */

import { useCallback, useEffect, useState } from "react";
import { consoleFetch, readJson, startVisibilityPoll } from "@/components/console/api";
import { S } from "@/components/console/strings";
import { toast } from "@/components/console/toast";
import type { AgentLoopResponse, AgentOperations, HealView } from "@/lib/agent-loop";
import {
  actionKey,
  postAgentLoopAction,
  reloadWhenServiceReturns,
  type AgentLoopActionKey,
  type AgentLoopActionResult,
} from "./actions";
import { EMPTY_PREVIEW_STATE, summarizePreview, type PreviewState } from "./preview";
import type { ActionGate } from "./types";

const POLL_INTERVAL_MS = 30_000;

export const EMPTY_HEAL: HealView = {
  available: false,
  mode: "unknown",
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
  guards: {
    killSwitch: false,
    redMain: false,
    errorBudgetFrozen: false,
    consecutiveFailures: 0,
    breakerUntil: null,
  },
  sources: [],
  scorecard: null,
  handoffQueue: [],
  items: [],
};

export const EMPTY_OPERATIONS: AgentOperations = {
  landLock: {
    present: false,
    live: false,
    stale: false,
    holder: null,
    feature: null,
    pid: null,
    since: null,
    heartbeatAt: null,
  },
  serves: [],
  aimd: {
    available: false,
    limit: null,
    action: null,
    healthyTicks: 0,
    cooldownUntil: null,
    reasons: [],
  },
  runnerLog: {
    available: false,
    path: ".serve/orchestrator/runner.log",
    lines: [],
    totalLines: 0,
    truncated: false,
    sizeBytes: 0,
    updatedAt: null,
  },
};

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
  if (action === "service-restart") return t.actions.serviceRestarting;
  if (!feature) return t.actionOk;
  switch (action) {
    case "orchestrator-take":
      return t.actions.takeOk.replace("{feature}", feature);
    case "orchestrator-approve":
      return t.actions.approveOk.replace("{feature}", feature);
    case "orchestrator-requeue":
      return t.actions.requeueOk.replace("{feature}", feature);
    case "orchestrator-retry":
      return t.actions.retryOk.replace("{feature}", feature);
    default:
      return t.actionOk;
  }
}

export function deriveActionGate(data: AgentLoopResponse): ActionGate {
  const control = data.controls.find((entry) => entry.key === "orchestrator-pause");
  if (!control) return { available: data.localArtifactsAvailable, reason: null };
  return { available: control.available, reason: control.available ? null : control.reason };
}

export function useAgentLoop() {
  const t = S.agentLoop;
  const [data, setData] = useState<AgentLoopResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [preview, setPreview] = useState<PreviewState>(EMPTY_PREVIEW_STATE);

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

  const refresh = useCallback(() => {
    setRefreshing(true);
    void load(true);
  }, [load]);

  const reload = useCallback(() => {
    void load(false);
  }, [load]);

  const runAction = useCallback(
    async (action: AgentLoopActionKey, feature?: string | null) => {
      if (busyKey) return;
      setBusyKey(actionKey(action, feature));
      try {
        const response = await postAgentLoopAction(action, feature);
        toast.success(actionToast(action, feature ?? null, response.runner));
        await load(true);
        /* The restart kills the process that serves this page; reload only
         * once it is back so the browser lands on the new build (F-180). */
        if (action === "service-restart") void reloadWhenServiceReturns();
      } catch (caught) {
        toast.error(caught instanceof Error ? caught.message : t.actionFailed);
      } finally {
        setBusyKey(null);
      }
    },
    [busyKey, load, t.actionFailed],
  );

  const runPreview = useCallback(async () => {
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
  }, [preview.loading, t.actions.previewFailed]);

  const clearPreview = useCallback(() => {
    setPreview(EMPTY_PREVIEW_STATE);
  }, []);

  return {
    data,
    loading,
    refreshing,
    error,
    busyKey,
    preview,
    refresh,
    reload,
    runAction,
    runPreview,
    clearPreview,
  };
}
