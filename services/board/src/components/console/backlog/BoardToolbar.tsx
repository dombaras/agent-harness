"use client";

import { Button, Icon, Input, Select } from "@/components/console/primitives";
import { S, fmt } from "@/components/console/strings";
import type { BacklogRowKind, BoardEpic, SortKey, TriageOptions } from "@/lib/backlog-view";
import { EMPTY_OPTIONS } from "@/lib/backlog-view";

export function BoardToolbar({
  options,
  onChange,
  epics,
  shown,
  total,
}: {
  options: TriageOptions;
  onChange: (next: TriageOptions) => void;
  epics: BoardEpic[];
  shown: number;
  total: number;
}) {
  const t = S.development;
  const set = <K extends keyof TriageOptions>(key: K, value: TriageOptions[K]) =>
    onChange({ ...options, [key]: value });

  const statuses: { value: BacklogRowKind; label: string }[] = [
    { value: "open", label: t.open },
    { value: "queued", label: t.queued },
    { value: "inprogress", label: t.inProgress },
    { value: "frozen", label: t.frozen },
    { value: "archive", label: t.archive },
  ];
  const sorts: { value: SortKey; label: string }[] = [
    { value: "priority", label: t.sortPriority },
    { value: "recent", label: t.sortRecent },
    { value: "id", label: t.sortId },
    { value: "epic", label: t.sortEpic },
  ];
  const isFiltered =
    options.query !== "" ||
    options.epic !== "" ||
    options.priority !== "" ||
    options.status !== "" ||
    options.continuationOnly ||
    options.sort !== EMPTY_OPTIONS.sort;

  return (
    <div className="c-toolbar">
      <div className="c-row" style={{ flex: 1 }}>
        <span className="c-muted" aria-hidden="true">
          <Icon name="search" />
        </span>
        <Input
          value={options.query}
          onChange={(e) => set("query", e.target.value)}
          placeholder={t.searchPlaceholder}
          aria-label={t.search}
          style={{ minWidth: 200, flex: 1 }}
        />
        <Select value={options.epic} aria-label={t.filterEpic} onChange={(e) => set("epic", e.target.value)}>
          <option value="">{t.allEpics}</option>
          {epics.map((epic) => (
            <option key={epic.key} value={epic.key}>
              {epic.label}
            </option>
          ))}
        </Select>
        <Select
          value={options.priority}
          aria-label={t.filterPriority}
          onChange={(e) => set("priority", e.target.value)}
        >
          <option value="">{t.allPriorities}</option>
          {["P1", "P2", "P3", "P4"].map((p) => (
            <option key={p} value={p}>
              {p}
            </option>
          ))}
        </Select>
        <Select
          value={options.status}
          aria-label={t.filterStatus}
          onChange={(e) => set("status", e.target.value as BacklogRowKind | "")}
        >
          <option value="">{t.allStatuses}</option>
          {statuses.map((status) => (
            <option key={status.value} value={status.value}>
              {status.label}
            </option>
          ))}
        </Select>
        <Select value={options.sort} aria-label={t.sort} onChange={(e) => set("sort", e.target.value as SortKey)}>
          {sorts.map((sort) => (
            <option key={sort.value} value={sort.value}>
              {t.sort}: {sort.label}
            </option>
          ))}
        </Select>
        <Button
          size="sm"
          variant={options.continuationOnly ? "default" : "outline"}
          aria-pressed={options.continuationOnly}
          onClick={() => set("continuationOnly", !options.continuationOnly)}
        >
          {t.focusContinuation}
        </Button>
        {isFiltered && (
          <Button size="sm" variant="ghost" onClick={() => onChange({ ...EMPTY_OPTIONS })}>
            <Icon name="x" />
            {t.clearFilters}
          </Button>
        )}
        <span className="c-badge c-badge--secondary c-ms-auto">{fmt(t.resultCount, { shown, total })}</span>
      </div>
    </div>
  );
}
