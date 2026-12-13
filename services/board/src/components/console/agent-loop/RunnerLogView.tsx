"use client";

/* Live-tailed `.serve/orchestrator/runner.log` viewer (F-173, F-175 Slice 2).
 *
 * Used both inside OperationsDock (seeded from the snapshot) and inside the
 * WorkItem drawer's Logs tab (no seed, so it fetches only while mounted).
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { consoleFetch, readJson, startVisibilityPoll } from "@/components/console/api";
import { Badge, Button, Icon, Skeleton } from "@/components/console/primitives";
import { S } from "@/components/console/strings";
import type { RunnerLogResponse } from "@/lib/agent-loop-log";
import { formatDateTime } from "@/lib/console-format";

const LOG_TAIL_POLL_MS = 5_000;

export function RunnerLogView({
  initialPreview,
  localArtifactsAvailable,
  onStartPreview,
}: {
  /** Snapshot seed from the operations payload; omit to fetch on mount. */
  initialPreview?: RunnerLogResponse | null;
  localArtifactsAvailable: boolean;
  onStartPreview?: () => void;
}) {
  const t = S.agentLoop.operationsDock;
  const [log, setLog] = useState<RunnerLogResponse | null>(initialPreview ?? null);
  const [loading, setLoading] = useState(!initialPreview);
  const [error, setError] = useState<string | null>(null);
  const [autoTail, setAutoTail] = useState(true);
  const preRef = useRef<HTMLPreElement>(null);

  const fetchLog = useCallback(
    async (background = false) => {
      if (!localArtifactsAvailable) return;
      if (!background) setLoading(true);
      try {
        const response = await consoleFetch("/api/console/agent-loop/runner-log?lines=200");
        setLog(await readJson<RunnerLogResponse>(response));
        setError(null);
      } catch (caught) {
        setError(caught instanceof Error ? caught.message : t.runnerLogError);
      } finally {
        setLoading(false);
      }
    },
    [localArtifactsAvailable, t.runnerLogError],
  );

  useEffect(() => {
    if (!localArtifactsAvailable) return;
    void fetchLog(false);
  }, [fetchLog, localArtifactsAvailable]);

  useEffect(() => {
    if (!autoTail || !localArtifactsAvailable) return;
    return startVisibilityPoll({ intervalMs: LOG_TAIL_POLL_MS, poll: () => void fetchLog(true) });
  }, [autoTail, fetchLog, localArtifactsAvailable]);

  useEffect(() => {
    if (autoTail && preRef.current) {
      preRef.current.scrollTop = preRef.current.scrollHeight;
    }
  }, [autoTail, log?.lines]);

  if (!localArtifactsAvailable) {
    return (
      <p className="c-small c-muted" style={{ margin: 0 }}>
        {S.agentLoop.limitationBody}
      </p>
    );
  }

  return (
    <div className="c-stack c-stack--sm">
      <div className="c-spread">
        <div className="c-row" style={{ gap: 8 }}>
          <span className="c-small c-mono c-muted">{log?.path ?? ""}</span>
          {log?.available ? (
            <Badge variant="secondary">{t.runnerLogLines.replace("{shown}", String(log.lines.length))}</Badge>
          ) : null}
          {log?.truncated ? (
            <Badge variant="outline">{t.runnerLogTruncated.replace("{total}", String(log.totalLines))}</Badge>
          ) : null}
          {log?.updatedAt ? (
            <span className="c-small c-muted c-tabular">
              {formatDateTime(log.updatedAt, "en-US", { timeStyle: "medium" })}
            </span>
          ) : null}
        </div>
        <div className="c-row" style={{ gap: 6 }}>
          <Button
            size="sm"
            variant="outline"
            className={autoTail ? "c-btn--active" : undefined}
            aria-pressed={autoTail}
            onClick={() => setAutoTail((prev) => !prev)}
          >
            <span className={autoTail ? "c-dot c-dot--pulse" : "c-dot"} aria-hidden="true" />
            {t.runnerLogAutoTail}
          </Button>
          <Button size="sm" variant="outline" disabled={loading} onClick={() => void fetchLog(false)}>
            <Icon name="refresh" className={loading ? "c-spin" : undefined} />
            {S.agentLoop.refresh}
          </Button>
        </div>
      </div>

      {error ? (
        <div className="c-alert c-alert--danger" role="alert">
          <Icon name="alert" />
          <p style={{ flex: 1 }}>{error}</p>
          <Button size="sm" variant="outline" onClick={() => void fetchLog(false)}>
            {S.agentLoop.retry}
          </Button>
        </div>
      ) : null}

      {!log ? (
        <div aria-busy="true" className="c-stack c-stack--sm">
          <Skeleton />
          <Skeleton />
          <Skeleton />
        </div>
      ) : !log.available ? (
        <div className="c-empty">
          <p style={{ margin: 0 }}>{t.runnerLogUnavailable}</p>
        </div>
      ) : log.lines.length === 0 ? (
        <div className="c-empty">
          <p style={{ margin: "0 0 10px" }}>{t.runnerLogEmpty}</p>
          {onStartPreview ? (
            <Button size="sm" variant="outline" onClick={onStartPreview}>
              <Icon name="route" />
              {S.agentLoop.actions.preview}
            </Button>
          ) : null}
        </div>
      ) : (
        <pre ref={preRef} className="c-log-view" role="log" aria-live="off">
          {log.lines.map((line, index) => (
            <div key={index}>
              <span className="c-log-line-num">{log.totalLines - log.lines.length + index + 1}</span>
              <span>{line}</span>
            </div>
          ))}
        </pre>
      )}
    </div>
  );
}
