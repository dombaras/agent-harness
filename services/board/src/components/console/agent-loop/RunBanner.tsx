"use client";

/* Run-loop banner (F-138).
 *
 * One status strip above the panel: whether autonomy is enabled, whether a
 * runner is actually advancing the queue, the run-loop lane heartbeat and the
 * orchestrator queue. It is pure status — operator actions live in
 * `RunActions` right below it.
 */

import { Badge } from "@/components/console/primitives";
import { S } from "@/components/console/strings";
import { formatDateTime } from "@/lib/console-format";
import type { AgentLane, AgentRunner, OrchestratorSummary } from "@/lib/agent-loop";
import { runnerLabel, statusLabel } from "./labels";

export function RunBanner({
  enabled,
  runner,
  loopLane,
  orchestrator,
  queueStalled,
  local,
}: {
  enabled: boolean;
  runner: AgentRunner;
  loopLane: AgentLane | undefined;
  orchestrator: OrchestratorSummary;
  queueStalled: boolean;
  local: boolean;
}) {
  const t = S.agentLoop;
  const loopStatus = loopLane?.status ?? "unknown";
  const loopRunning = loopStatus === "running";
  const loopLastSeen = loopLane?.lastAt
    ? formatDateTime(loopLane.lastAt, "en-US", { timeStyle: "short" })
    : null;
  const loopDetail = loopRunning
    ? [loopLane?.detail, loopLastSeen ? t.loopStatus.runningDetail.replace("{time}", loopLastSeen) : null]
        .filter(Boolean)
        .join(" · ")
    : loopLane?.detail ?? t.loopStatus.stoppedDetail;
  const loopDot = loopRunning
    ? " c-dot--on"
    : loopStatus === "unknown" || loopLane?.stale
      ? " c-dot--warn"
      : "";

  return (
    <div
      className="c-row"
      style={{
        border: "1px solid var(--c-border)",
        borderRadius: 10,
        background: "var(--c-muted-bg)",
        padding: 12,
        columnGap: 24,
        rowGap: 6,
      }}
    >
      <div className="c-row" style={{ gap: 6 }}>
        <span style={{ fontWeight: 500 }}>{t.autonomy.label}</span>
        <Badge variant={enabled ? "default" : "secondary"}>{enabled ? t.autonomy.on : t.autonomy.off}</Badge>
        <span className="c-muted c-small">
          {t.autonomy.title}: {runnerLabel(runner.status)}
          {runner.detail ? ` · ${runner.detail}` : ""}
        </span>
      </div>

      {local ? (
        <>
          <div className="c-row" style={{ gap: 6 }}>
            <span className={`c-dot${loopDot}`} aria-hidden="true" />
            <span style={{ fontWeight: 500 }}>{t.loopStatus.title}</span>
            <Badge variant={loopRunning ? "default" : "secondary"}>{statusLabel(loopStatus)}</Badge>
            <span className="c-muted c-small">{loopDetail}</span>
          </div>

          <div className="c-row" style={{ gap: 6 }}>
            <span style={{ fontWeight: 500 }}>{t.loopStatus.queueTitle}</span>
            <Badge
              variant={orchestrator.paused ? "destructive" : orchestrator.activeCount > 0 ? "default" : "secondary"}
            >
              {orchestrator.paused
                ? t.loopStatus.paused
                : orchestrator.activeCount > 0
                  ? t.loopStatus.queueActive
                      .replace("{active}", String(orchestrator.activeCount))
                      .replace("{queued}", String(orchestrator.queuedCount))
                  : t.loopStatus.queueIdle}
            </Badge>
            {orchestrator.paused && orchestrator.detail ? (
              <span className="c-muted c-small">{orchestrator.detail}</span>
            ) : queueStalled ? (
              <span className="c-muted c-small">
                {t.loopStatus.queueStalled.replace("{queued}", String(orchestrator.queuedCount))}
              </span>
            ) : null}
          </div>
        </>
      ) : null}
    </div>
  );
}
