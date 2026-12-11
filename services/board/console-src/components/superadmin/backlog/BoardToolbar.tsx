"use client";

import { Search, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { BacklogRowKind, BoardEpic, SortKey, TriageOptions } from "@/lib/backlog-view";
import { EMPTY_OPTIONS } from "@/lib/backlog-view";

const selectClass =
  "h-10 rounded-md border border-input bg-background px-2 text-sm ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2";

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
  const t = useTranslations("Superadmin.development");
  const set = <K extends keyof TriageOptions>(key: K, value: TriageOptions[K]) =>
    onChange({ ...options, [key]: value });

  const statuses: { value: BacklogRowKind; label: string }[] = [
    { value: "open", label: t("open") },
    { value: "queued", label: t("queued") },
    { value: "inprogress", label: t("inProgress") },
    { value: "frozen", label: t("frozen") },
    { value: "archive", label: t("archive") },
  ];
  const sorts: { value: SortKey; label: string }[] = [
    { value: "priority", label: t("sortPriority") },
    { value: "recent", label: t("sortRecent") },
    { value: "id", label: t("sortId") },
    { value: "epic", label: t("sortEpic") },
  ];
  const isFiltered =
    options.query !== "" ||
    options.epic !== "" ||
    options.priority !== "" ||
    options.status !== "" ||
    options.continuationOnly ||
    options.sort !== EMPTY_OPTIONS.sort;

  return (
    <div className="space-y-2 rounded-lg border bg-muted/30 p-3">
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-[200px] flex-1">
          <Search className="pointer-events-none absolute start-2 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={options.query}
            onChange={(e) => set("query", e.target.value)}
            placeholder={t("searchPlaceholder")}
            aria-label={t("search")}
            className="ps-8"
          />
        </div>
        <select
          className={selectClass}
          value={options.epic}
          aria-label={t("filterEpic")}
          onChange={(e) => set("epic", e.target.value)}
        >
          <option value="">{t("allEpics")}</option>
          {epics.map((e) => (
            <option key={e.key} value={e.key}>
              {e.label}
            </option>
          ))}
        </select>
        <select
          className={selectClass}
          value={options.priority}
          aria-label={t("filterPriority")}
          onChange={(e) => set("priority", e.target.value)}
        >
          <option value="">{t("allPriorities")}</option>
          {["P1", "P2", "P3", "P4"].map((p) => (
            <option key={p} value={p}>
              {p}
            </option>
          ))}
        </select>
        <select
          className={selectClass}
          value={options.status}
          aria-label={t("filterStatus")}
          onChange={(e) => set("status", e.target.value as BacklogRowKind | "")}
        >
          <option value="">{t("allStatuses")}</option>
          {statuses.map((s) => (
            <option key={s.value} value={s.value}>
              {s.label}
            </option>
          ))}
        </select>
        <select
          className={selectClass}
          value={options.sort}
          aria-label={t("sort")}
          onChange={(e) => set("sort", e.target.value as SortKey)}
        >
          {sorts.map((s) => (
            <option key={s.value} value={s.value}>
              {t("sort")}: {s.label}
            </option>
          ))}
        </select>
        <Button
          size="sm"
          variant={options.continuationOnly ? "default" : "outline"}
          aria-pressed={options.continuationOnly}
          onClick={() => set("continuationOnly", !options.continuationOnly)}
        >
          {t("focusContinuation")}
        </Button>
        {isFiltered && (
          <Button size="sm" variant="ghost" onClick={() => onChange({ ...EMPTY_OPTIONS })}>
            <X className="me-1 h-4 w-4" />
            {t("clearFilters")}
          </Button>
        )}
        <Badge variant="secondary" className="ms-auto">
          {t("resultCount", { shown, total })}
        </Badge>
      </div>
    </div>
  );
}
