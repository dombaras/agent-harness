"use client";

/* 4-column Heal Fix Items Board (Classified | In repair | Blocked | Closed) (F-173). */

import { useMemo, useState } from "react";
import { Badge, Button, Input, Select } from "@/components/console/primitives";
import { S } from "@/components/console/strings";
import type { HealItemView, HealStage } from "@/lib/agent-loop";
import { FeatureLink } from "./FeatureLink";
import { healStageLabel, healStateLabel, severityTone } from "./labels";

const CLOSED_CAP = 10;
const STAGE_ORDER: HealStage[] = ["classified", "attempting", "blocked", "closed"];

function stateToneClass(state: string | null): string {
  if (state === "verified" || state === "landed") return "c-tone-ok";
  if (state === "escalated" || state === "reverted" || state === "quarantined") return "c-tone-danger";
  if (state === "reopened" || state === "observing") return "c-tone-amber";
  return "c-tone-neutral";
}

function HealCard({
  item,
  onInspect,
  onSelectFeature,
  onInspectInDev,
}: {
  item: HealItemView;
  onInspect: (item: HealItemView) => void;
  onSelectFeature?: (feature: string) => void;
  onInspectInDev?: (feature: string) => void;
}) {
  const t = S.agentLoop.heal;
  const stateLabel = healStateLabel(item.state);
  const boardId = item.boardFeature ?? item.boardRow;
  const snippet = item.errorSnippet || item.errorLine;

  return (
    <article className="c-heal-item" onClick={() => onInspect(item)}>
      <button
        type="button"
        className="c-card-trigger c-clamp-2 c-break"
        style={{ fontWeight: 600, fontSize: 13 }}
        onClick={(event) => {
          event.stopPropagation();
          onInspect(item);
        }}
      >
        {item.title}
      </button>

      <div className="c-row" style={{ gap: 5 }}>
        {item.source ? <Badge variant="outline">{item.source}</Badge> : null}
        {item.severity ? (
          <Badge variant="outline" className={`c-tone-${severityTone(item.severity)}`}>
            {item.severity}
          </Badge>
        ) : null}
        {stateLabel ? (
          <Badge variant="outline" className={stateToneClass(item.state)}>
            {stateLabel}
          </Badge>
        ) : null}
        {item.occurrences !== null ? (
          <Badge variant="secondary" className="c-ms-auto">
            {t.occurrencesShort.replace("{count}", String(item.occurrences))}
          </Badge>
        ) : null}
      </div>

      {snippet ? (
        <p className="c-mono c-truncate c-heal-error" title={snippet}>
          {snippet}
        </p>
      ) : null}

      <div className="c-row" style={{ gap: 6 }}>
        <span className="c-small c-muted c-tabular">
          {t.attempts.replace("{count}", String(item.attempts))}
        </span>
        {boardId ? (
          <span onClick={(event) => event.stopPropagation()}>
            <FeatureLink feature={boardId} onSelect={onSelectFeature} />
          </span>
        ) : null}
        {item.devStatus ? (
          <button
            type="button"
            className="c-heal-chip c-ms-auto"
            onClick={(event) => {
              event.stopPropagation();
              onInspectInDev?.(item.devStatus!.feature);
            }}
          >
            <span>{t.devStatusLabel.replace("{station}", item.devStatus.stationLabel)}</span>
          </button>
        ) : item.readyForDev ? (
          <Badge variant="outline" className="c-tone-ok c-ms-auto">
            {t.readyForDev}
          </Badge>
        ) : item.awaitingBoardRow ? (
          <Badge variant="outline" className="c-tone-amber c-ms-auto">
            {t.awaitingBoardRow}
          </Badge>
        ) : null}
      </div>
    </article>
  );
}

export function HealBoard({
  items,
  onInspect,
  onSelectFeature,
  onInspectInDev,
}: {
  items: HealItemView[];
  onInspect: (item: HealItemView) => void;
  onSelectFeature?: (feature: string) => void;
  onInspectInDev?: (feature: string) => void;
}) {
  const t = S.agentLoop.heal;
  const [query, setQuery] = useState("");
  const [sourceFilter, setSourceFilter] = useState("all");
  const [showAllClosed, setShowAllClosed] = useState(false);

  const distinctSources = useMemo(() => {
    const set = new Set<string>();
    for (const item of items) {
      if (item.source) set.add(item.source);
    }
    return [...set].sort();
  }, [items]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return items.filter((item) => {
      if (sourceFilter !== "all" && item.source !== sourceFilter) return false;
      if (!q) return true;
      return (
        item.id.toLowerCase().includes(q) ||
        item.title.toLowerCase().includes(q) ||
        (item.signature?.toLowerCase().includes(q) ?? false) ||
        (item.errorLine?.toLowerCase().includes(q) ?? false) ||
        (item.boardFeature?.toLowerCase().includes(q) ?? false)
      );
    });
  }, [items, query, sourceFilter]);

  const hasFilter = query.trim().length > 0 || sourceFilter !== "all";

  return (
    <section className="c-stack c-stack--sm" aria-label={t.boardTitle}>
      <div className="c-spread">
        <h2 style={{ margin: 0, fontSize: 15, fontWeight: 700 }}>{t.boardTitle}</h2>
        <div className="c-row" style={{ gap: 8 }}>
          <Input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t.searchPlaceholder}
            aria-label={t.searchPlaceholder}
            style={{ width: 220 }}
          />
          {distinctSources.length > 0 ? (
            <Select
              value={sourceFilter}
              onChange={(event) => setSourceFilter(event.target.value)}
              aria-label={t.filterSource}
              style={{ width: "auto" }}
            >
              <option value="all">{t.allSources}</option>
              {distinctSources.map((src) => (
                <option key={src} value={src}>
                  {src}
                </option>
              ))}
            </Select>
          ) : null}
          {hasFilter ? (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setQuery("");
                setSourceFilter("all");
              }}
            >
              {t.clearFilters}
            </Button>
          ) : null}
        </div>
      </div>

      {filtered.length === 0 && hasFilter ? (
        <div className="c-empty">
          <p style={{ margin: "0 0 8px" }}>{t.emptyFiltered}</p>
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              setQuery("");
              setSourceFilter("all");
            }}
          >
            {t.clearFilters}
          </Button>
        </div>
      ) : (
        <div className="c-heal-board-scroll">
          <div className="c-heal-stages">
            {STAGE_ORDER.map((stage) => {
              const stageItems = filtered.filter((item) => item.stage === stage);
              const shown = stage === "closed" && !showAllClosed ? stageItems.slice(0, CLOSED_CAP) : stageItems;
              const overflow = stage === "closed" ? stageItems.length - shown.length : 0;

              return (
                <div key={stage} className="c-heal-col" aria-label={healStageLabel(stage)}>
                  <header className="c-heal-col-head">
                    <h3>{healStageLabel(stage)}</h3>
                    <Badge variant={stage === "blocked" && stageItems.length > 0 ? "destructive" : "secondary"}>
                      {stageItems.length}
                    </Badge>
                  </header>
                  <div className="c-heal-stage-list">
                    {shown.length === 0 ? (
                      <div className="c-station-idle">{t.stageEmpty}</div>
                    ) : (
                      shown.map((item) => (
                        <HealCard
                          key={item.id}
                          item={item}
                          onInspect={onInspect}
                          onSelectFeature={onSelectFeature}
                          onInspectInDev={onInspectInDev}
                        />
                      ))
                    )}
                    {stage === "closed" && overflow > 0 ? (
                      <Button size="sm" variant="ghost" onClick={() => setShowAllClosed(true)}>
                        {t.moreClosed.replace("{count}", String(overflow))}
                      </Button>
                    ) : null}
                    {stage === "closed" && showAllClosed && stageItems.length > CLOSED_CAP ? (
                      <Button size="sm" variant="ghost" onClick={() => setShowAllClosed(false)}>
                        {t.showFewer}
                      </Button>
                    ) : null}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </section>
  );
}
