"use client";

/* Collapsed Dev queue with a Next-up explanation (F-175 Slice 1).
 *
 * Intake stops being a permanent left rail: a single `Queue (n)` button expands
 * the origin-filtered backlog inline. The one-line Next-up row explains why the
 * factory will pick that item and keeps Preview/Start within reach.
 */

import { useMemo, useState } from "react";
import { Badge, Button, Icon } from "@/components/console/primitives";
import { S } from "@/components/console/strings";
import type { ControlState } from "@/lib/agent-loop";
import type { FactoryIntake, FactoryOrigin, FactoryStation } from "@/lib/agent-loop-factory";
import { buildIntakeEntries, selectNextUp } from "@/lib/agent-loop-view-model";
import { actionKey } from "./actions";
import { formatRelativeAge, intakeKindLabel, priorityClass } from "./labels";
import { OriginBadge } from "./OriginBadge";
import type { PreviewState } from "./preview";
import type { FeatureActions } from "./types";

type OriginFilter = "all" | FactoryOrigin;

const MISSING = S.agentLoop.inspector.none;

export function QueuePanel({
  intake,
  station,
  actions,
  preview,
  runControl,
  onControl,
  onPreview,
  onInspectFeature,
}: {
  intake: FactoryIntake;
  station?: FactoryStation;
  actions: FeatureActions;
  preview: PreviewState;
  runControl?: ControlState;
  onControl: (control: ControlState) => void;
  onPreview: () => void;
  onInspectFeature: (feature: string) => void;
}) {
  const t = S.agentLoop.controlRoom;
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState<OriginFilter>("all");
  const entries = useMemo(() => buildIntakeEntries(intake, station), [intake, station]);
  const next = useMemo(() => selectNextUp(intake, station), [intake, station]);

  const counts = useMemo(() => {
    const map: Record<OriginFilter, number> = { all: entries.length, heal: 0, feedback: 0, board: 0 };
    for (const entry of entries) map[entry.origin] += 1;
    return map;
  }, [entries]);

  const filtered = entries.filter((entry) => filter === "all" || entry.origin === filter);
  const nextReason = next
    ? [
        next.priority ?? MISSING,
        t.unblocked,
        t.queuedAge.replace(
          "{age}",
          next.elapsedMs === null ? MISSING : formatRelativeAge(next.elapsedMs),
        ),
      ].join(" · ")
    : null;

  return (
    <section className="c-queue-panel" aria-label={t.queue}>
      {next ? (
        <div className="c-nextup">
          <span className="c-nextup-label">{t.nextUp}</span>
          <button
            type="button"
            className="c-card-trigger c-mono c-nextup-id"
            onClick={() => onInspectFeature(next.id)}
          >
            {next.id}
          </button>
          <span className="c-small c-muted c-tabular">{nextReason}</span>
          <div className="c-row c-nextup-actions">
            <Button size="sm" variant="outline" disabled={preview.loading} onClick={onPreview}>
              <Icon name={preview.loading ? "spinner" : "route"} className={preview.loading ? "c-spin" : undefined} />
              {preview.loading ? S.agentLoop.actions.previewRunning : S.agentLoop.actions.preview}
            </Button>
            {runControl?.available ? (
              <Button
                size="sm"
                variant="default"
                disabled={actions.busyKey === runControl.key}
                onClick={() => onControl(runControl)}
              >
                <Icon name="play" />
                {actions.busyKey === runControl.key ? S.agentLoop.working : t.start}
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}

      <div className="c-queue-head">
        <Button size="sm" variant="outline" aria-expanded={open} onClick={() => setOpen((prev) => !prev)}>
          <Icon name={open ? "chevron-left" : "chevron-right"} />
          {t.queueButton.replace("{count}", String(entries.length))}
        </Button>
        {open ? (
          <div className="c-filter-chips" role="group" aria-label={t.queue}>
            {(["all", "heal", "feedback", "board"] as OriginFilter[]).map((id) => (
              <button
                key={id}
                type="button"
                className="c-filter-chip"
                aria-pressed={filter === id}
                onClick={() => setFilter(id)}
              >
                <span>{S.agentLoop.intakeRail.filters[id]}</span>
                <span>{counts[id]}</span>
              </button>
            ))}
          </div>
        ) : null}
      </div>

      {!intake.available ? (
        <p className="c-small c-muted c-queue-note">
          {S.agentLoop.factory.intakeUnavailable.replace("{note}", intake.note)}
        </p>
      ) : null}

      {open && intake.available ? (
        <div className="c-queue-list">
          {entries.length === 0 ? (
            <p className="c-small c-muted c-queue-note">{t.queueEmpty}</p>
          ) : filtered.length === 0 ? (
            <p className="c-small c-muted c-queue-note">{S.agentLoop.intakeRail.emptyFiltered}</p>
          ) : (
            filtered.map((entry) => {
              const busy = actions.busyKey === actionKey("orchestrator-take", entry.id);
              const kindLabel = entry.journaled
                ? entry.running
                  ? S.agentLoop.factory.running
                  : S.agentLoop.factory.queued
                : intakeKindLabel(entry.kind);
              return (
                <article
                  key={entry.id}
                  className="c-queue-row"
                  onClick={() => onInspectFeature(entry.id)}
                >
                  <button
                    type="button"
                    className="c-card-trigger c-mono c-run-id"
                    onClick={(event) => {
                      event.stopPropagation();
                      onInspectFeature(entry.id);
                    }}
                  >
                    {entry.id}
                  </button>
                  {entry.priority ? (
                    <Badge variant="secondary" className={priorityClass(entry.priority)}>
                      {entry.priority}
                    </Badge>
                  ) : null}
                  <Badge variant="outline">{kindLabel}</Badge>
                  <span className="c-small c-muted c-truncate c-queue-task" title={entry.task}>
                    {entry.task || MISSING}
                  </span>
                  <div className="c-row c-queue-row-actions">
                    {entry.origin !== "board" ? (
                      <OriginBadge origin={entry.origin} healId={entry.healId} onInspectHeal={actions.onInspectHeal} />
                    ) : null}
                    {entry.canTake && actions.gate.available ? (
                      <Button
                        size="sm"
                        variant="default"
                        disabled={busy}
                        onClick={(event) => {
                          event.stopPropagation();
                          actions.onAction("orchestrator-take", entry.id);
                        }}
                      >
                        <Icon name="arrow-right" />
                        {busy ? t.taking : t.take}
                      </Button>
                    ) : null}
                  </div>
                </article>
              );
            })
          )}
        </div>
      ) : null}
    </section>
  );
}
