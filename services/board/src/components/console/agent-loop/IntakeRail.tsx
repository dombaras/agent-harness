"use client";

/* Searchable, filterable, collapsible Dev Loop Intake Rail (F-173).
 *
 * Isolates backlog intake volume from the 5 active pipeline columns so dozens
 * of queued board rows never stretch active stations.
 */

import { useMemo, useState } from "react";
import { Badge, Button, Icon, Input } from "@/components/console/primitives";
import { S } from "@/components/console/strings";
import type { FactoryBoardRow, FactoryIntake, FactoryItem, FactoryOrigin, FactoryStation } from "@/lib/agent-loop-factory";
import { actionKey } from "./actions";
import { intakeKindLabel, priorityClass, rowOrigin } from "./labels";
import { OriginBadge } from "./OriginBadge";
import type { FeatureActions } from "./types";

type OriginFilter = "all" | FactoryOrigin;

interface NormalizedIntakeEntry {
  id: string;
  task: string;
  priority: string | null;
  kindLabel: string;
  epic: string | null;
  origin: FactoryOrigin;
  healId: string | null;
  canTake: boolean;
  row: FactoryBoardRow | null;
  item: FactoryItem | null;
}

export function IntakeRail({
  intake,
  station,
  actions,
  collapsed,
  onToggleCollapse,
  onInspectFeature,
}: {
  intake: FactoryIntake;
  station: FactoryStation | undefined;
  actions: FeatureActions;
  collapsed: boolean;
  onToggleCollapse: () => void;
  onInspectFeature: (feature: string) => void;
}) {
  const t = S.agentLoop;
  const rail = t.intakeRail;
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<OriginFilter>("all");

  const entries = useMemo<NormalizedIntakeEntry[]>(() => {
    const listed = new Set<string>();
    const list: NormalizedIntakeEntry[] = [];
    for (const row of intake.rows) {
      listed.add(row.id);
      const prov = rowOrigin(row);
      list.push({
        id: row.id,
        task: row.task || t.intake.taskFallback,
        priority: row.priority || null,
        kindLabel: intakeKindLabel(row.kind),
        epic: row.epic || null,
        origin: prov.origin,
        healId: prov.healId,
        canTake: true,
        row,
        item: null,
      });
    }
    for (const item of station?.items ?? []) {
      if (listed.has(item.feature)) continue;
      list.push({
        id: item.feature,
        task: item.task || item.reason || t.intake.taskFallback,
        priority: item.priority ?? item.boardPriority ?? null,
        kindLabel: item.running ? t.factory.running : t.factory.queued,
        epic: null,
        origin: item.origin,
        healId: item.healId ?? null,
        canTake: false,
        row: null,
        item,
      });
    }
    return list;
  }, [intake.rows, station, t.factory.queued, t.factory.running, t.intake.taskFallback]);

  const counts = useMemo(() => {
    const map: Record<OriginFilter, number> = { all: entries.length, heal: 0, feedback: 0, board: 0 };
    for (const entry of entries) map[entry.origin] += 1;
    return map;
  }, [entries]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return entries.filter((entry) => {
      if (filter !== "all" && entry.origin !== filter) return false;
      if (!q) return true;
      return (
        entry.id.toLowerCase().includes(q) ||
        entry.task.toLowerCase().includes(q) ||
        (entry.epic?.toLowerCase().includes(q) ?? false) ||
        (entry.healId?.toLowerCase().includes(q) ?? false)
      );
    });
  }, [entries, filter, query]);

  if (collapsed) {
    return (
      <div className="c-row">
        <Button size="sm" variant="outline" onClick={onToggleCollapse}>
          <Icon name="chevron-right" />
          {rail.expand.replace("{count}", String(entries.length))}
        </Button>
      </div>
    );
  }

  const filterChips: Array<{ id: OriginFilter; label: string }> = [
    { id: "all", label: rail.filters.all },
    { id: "heal", label: rail.filters.heal },
    { id: "feedback", label: rail.filters.feedback },
    { id: "board", label: rail.filters.board },
  ];

  const hasFilter = query.trim().length > 0 || filter !== "all";

  return (
    <aside className="c-intake-rail" aria-label={rail.title}>
      <div className="c-intake-head">
        <div className="c-row" style={{ gap: 6 }}>
          <h2>{rail.title}</h2>
          <Badge variant="secondary">{entries.length}</Badge>
        </div>
        <Button
          size="icon"
          variant="ghost"
          onClick={onToggleCollapse}
          aria-label={rail.collapse}
          title={rail.collapse}
        >
          <Icon name="chevron-left" />
        </Button>
      </div>

      <div className="c-intake-controls">
        <Input
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={rail.searchPlaceholder}
          aria-label={rail.searchPlaceholder}
        />
        <div className="c-filter-chips" role="group" aria-label="Filter intake by origin">
          {filterChips.map((chip) => (
            <button
              key={chip.id}
              type="button"
              className="c-filter-chip"
              aria-pressed={filter === chip.id}
              onClick={() => setFilter(chip.id)}
            >
              <span>{chip.label}</span>
              <span>{counts[chip.id]}</span>
            </button>
          ))}
        </div>
      </div>

      <div className="c-intake-list">
        {!intake.available ? (
          <p className="c-small c-muted" style={{ margin: 0 }}>
            {t.factory.intakeUnavailable.replace("{note}", intake.note)}
          </p>
        ) : entries.length === 0 ? (
          <p className="c-small c-muted" style={{ margin: "8px 4px", textAlign: "center" }}>
            {rail.empty}
          </p>
        ) : filtered.length === 0 ? (
          <div className="c-stack c-stack--sm" style={{ alignItems: "center", paddingBlock: 16 }}>
            <p className="c-small c-muted" style={{ margin: 0, textAlign: "center" }}>
              {rail.emptyFiltered}
            </p>
            {hasFilter ? (
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  setQuery("");
                  setFilter("all");
                }}
              >
                {rail.clearFilters}
              </Button>
            ) : null}
          </div>
        ) : (
          filtered.map((entry) => {
            const busy = actions.busyKey === actionKey("orchestrator-take", entry.id);
            return (
              <article
                key={entry.id}
                className="c-intake-card"
                onClick={() => onInspectFeature(entry.id)}
              >
                <div className="c-row" style={{ gap: 6 }}>
                  <button
                    type="button"
                    className="c-card-trigger c-mono"
                    style={{ fontWeight: 700, fontSize: 12 }}
                    aria-label={rail.inspect.replace("{feature}", entry.id)}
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
                  <Badge variant="outline">{entry.kindLabel}</Badge>
                  {entry.canTake && actions.gate.available ? (
                    <Button
                      size="sm"
                      variant="default"
                      className="c-ms-auto"
                      disabled={busy}
                      onClick={(event) => {
                        event.stopPropagation();
                        actions.onAction("orchestrator-take", entry.id);
                      }}
                    >
                      <Icon name="arrow-right" />
                      {busy ? t.intake.taking : t.intake.take}
                    </Button>
                  ) : null}
                </div>

                <p className="c-small c-clamp-2 c-break" style={{ margin: 0 }}>
                  {entry.task}
                </p>

                {entry.origin !== "board" || entry.epic ? (
                  <div className="c-row" style={{ gap: 5 }}>
                    <OriginBadge
                      origin={entry.origin}
                      healId={entry.healId}
                      onInspectHeal={actions.onInspectHeal}
                    />
                    {entry.epic ? (
                      <span className="c-small c-muted c-truncate" title={entry.epic}>
                        {entry.epic}
                      </span>
                    ) : null}
                  </div>
                ) : null}
              </article>
            );
          })
        )}
      </div>
    </aside>
  );
}
