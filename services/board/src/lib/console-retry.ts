/**
 * Console → orchestrator retry contract (F-176, pure, unit-testable).
 *
 * The legacy `orchestrator requeue` CLI only migrates a `ready` enqueue job and
 * refuses anything else, so a failed run could not be retried from the console.
 * Retry instead moves the feature's *failed* journal job back into the queue
 * through the store (`failed → retry_wait → queued`), the same legal transition
 * the CLI uses. A refusal is a plain-language 4xx, never a raw store reason.
 *
 * The store is injected so this module never touches the filesystem and every
 * branch (no failed job, refused transition, partial transition) is testable.
 */

/** Minimal store shape (see `scripts/qa/orchestrator-store.js`). */
export interface RetryJob {
  id?: string;
  feature?: string;
  phase?: string;
  state?: string;
  updatedAt?: number;
}

export interface RetryTransition {
  ok: boolean;
  job?: RetryJob;
  reason?: string;
  code?: string;
}

export interface RetryStore {
  readState(root: string): { jobs?: Record<string, RetryJob> } | null | undefined;
  transitionJob(root: string, id: string, to: string, meta?: Record<string, unknown>): RetryTransition;
  /** The queue is shared by every worktree; retries must write the main journal. */
  controlRoot?(root: string): string;
}

export type RetryOutcome =
  | { ok: true; feature: string; from: string; job: RetryJob }
  | { ok: false; status: number; error: string };

const RETRY_REASON = "retry requested from the harness console";

/** The failed job for one feature, newest first; null when none is retryable. */
export function findFailedJob(
  jobs: Record<string, RetryJob> | undefined,
  feature: string,
): RetryJob | null {
  const needle = feature.trim().toUpperCase();
  const failed = Object.values(jobs ?? {}).filter(
    (job) => job && String(job.feature ?? "").trim().toUpperCase() === needle && job.state === "failed",
  );
  if (failed.length === 0) return null;
  return failed.reduce((best, job) =>
    (Number(job.updatedAt) || 0) >= (Number(best.updatedAt) || 0) ? job : best,
  );
}

/**
 * Retry the feature's failed job `failed → retry_wait → queued`.
 *
 * - no failed job      → 422, `F-397 has no failed job to retry.`
 * - first step refused → 422, names the feature and the store's reason
 * - second step refused → 500, says the job is parked at retry_wait so the
 *   operator knows the journal is half-updated
 */
export function retryFailedJob(store: RetryStore, root: string, feature: string): RetryOutcome {
  const target = store.controlRoot ? store.controlRoot(root) : root;
  const state = store.readState(target);
  const job = findFailedJob(state?.jobs, feature);
  const id = job && typeof job.id === "string" && job.id.trim() ? job.id.trim() : null;
  if (!job || !id) {
    return { ok: false, status: 422, error: `${feature} has no failed job to retry.` };
  }

  const first = store.transitionJob(target, id, "retry_wait", {
    code: "operator_retry",
    reason: RETRY_REASON,
  });
  if (!first.ok) {
    return {
      ok: false,
      status: 422,
      error: `${feature} could not be retried: ${first.reason || "the job refused the transition"}.`,
    };
  }

  const second = store.transitionJob(target, id, "queued", {
    code: "operator_retry",
    reason: "waiting to be admitted",
  });
  if (!second.ok) {
    return {
      ok: false,
      status: 500,
      error: `${feature} moved to retry_wait but could not be queued: ${second.reason || "unknown reason"}.`,
    };
  }

  return { ok: true, feature, from: String(job.state ?? "failed"), job: second.job ?? job };
}
