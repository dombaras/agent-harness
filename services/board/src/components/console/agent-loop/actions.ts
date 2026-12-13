"use client";

/* Console → agent-loop action client (F-138).
 *
 * One place for the POST shape the actions route accepts: `{action, feature?}`.
 * The route validates the feature id and answers `{ok, action, feature, result}`
 * on success and `{error}` with a non-2xx status on failure; `readJson` turns
 * the latter into a thrown `Error`, so callers only need try/catch.
 */

import { consoleFetch, readJson } from "@/components/console/api";
import type { ControlState } from "@/lib/agent-loop";

export type AgentLoopActionKey = ControlState["key"] | "orchestrator-retry";

/** Actions that always carry a board feature id. */
export type FeatureActionKey =
  | "orchestrator-take"
  | "orchestrator-approve"
  | "orchestrator-requeue"
  | "orchestrator-retry"
  /* The per-run Start button sends the feature id so the row can show busy
   * state; the route ignores it and starts the detached runner (F-178). */
  | "orchestrator-run";

export interface AgentLoopActionResult {
  ok: true;
  action: string;
  feature: string | null;
  result: Record<string, unknown>;
  /** Present on `orchestrator-run` and on a take that auto-started the loop. */
  runner?: { started: boolean; reason: string; detail?: string };
}

/** Stable key for per-row/per-control busy rendering. */
export function actionKey(action: string, feature?: string | null): string {
  return feature ? `${action}:${feature}` : action;
}

export async function postAgentLoopAction(
  action: AgentLoopActionKey,
  feature?: string | null,
): Promise<AgentLoopActionResult> {
  const payload: { action: AgentLoopActionKey; feature?: string } = { action };
  if (feature) payload.feature = feature;
  const response = await consoleFetch("/api/console/agent-loop/actions", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return readJson<AgentLoopActionResult>(response);
}

/**
 * The restart rebuilds while the old process is still serving, so reload only
 * after the service has gone down and come back — otherwise the page would
 * refresh into the stale build and then lose its server.
 */
export async function reloadWhenServiceReturns(timeoutMs = 180_000, intervalMs = 2_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let sawDown = false;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
    try {
      const response = await fetch("/api/health", { cache: "no-store" });
      if (!response.ok) {
        sawDown = true;
      } else if (sawDown) {
        window.location.reload();
        return;
      }
    } catch {
      sawDown = true;
    }
  }
}
