"use client";

import { useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import { ArrowRight, Check, Database, History, ListTodo, Plus } from "lucide-react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { StateError } from "@/components/superadmin/StateError";
import { CardMenu } from "@/components/superadmin/backlog/CardMenu";
import { AddDialog } from "@/components/superadmin/backlog/AddDialog";
import { ArchiveDialog } from "@/components/superadmin/backlog/ArchiveDialog";
import { FreezeDialog } from "@/components/superadmin/backlog/FreezeDialog";
import { BoardToolbar } from "@/components/superadmin/backlog/BoardToolbar";
import { RowDetailDialog } from "@/components/superadmin/backlog/RowDetailDialog";
import type { BacklogAction, BacklogBoard } from "@/components/superadmin/backlog/types";
import {
  EMPTY_OPTIONS,
  RECENT_STORAGE_KEY,
  epicLabel,
  flattenBoard,
  parseRecent,
  pushRecent,
  relatedByEpic,
  triageRows,
  type TriageOptions,
  type TriageRow,
} from "@/lib/backlog-view";

export type { BacklogAction, BacklogBoard } from "@/components/superadmin/backlog/types";

const RECENTS_EVENT = "backlog-recents";

function subscribeRecents(cb: () => void) {
  window.addEventListener("storage", cb);
  window.addEventListener(RECENTS_EVENT, cb);
  return () => {
    window.removeEventListener("storage", cb);
    window.removeEventListener(RECENTS_EVENT, cb);
  };
}

function readRecents() {
  return window.localStorage.getItem(RECENT_STORAGE_KEY) ?? "";
}

function writeRecents(list: string[]) {
  window.localStorage.setItem(RECENT_STORAGE_KEY, JSON.stringify(list));
  window.dispatchEvent(new Event(RECENTS_EVENT));
}

function EpicBadge({ epicKey, epics }: { epicKey: string; epics: BacklogBoard["epics"] }) {
  const label = epicLabel(epicKey, epics);
  if (!label) return null;
  return <Badge variant="secondary" className="me-auto">{label}</Badge>;
}

function Section({
  title,
  count,
  children,
  className,
}: {
  title: string;
  count: number;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={`flex flex-col overflow-hidden rounded-lg border bg-muted/30 ${className ?? ""}`}>
      <div className="flex items-center gap-2 border-b px-3 py-2">
        <h3 className="text-sm font-semibold">{title}</h3>
        <Badge variant="secondary" className="ms-auto">{count}</Badge>
      </div>
      <div className="flex-1 overflow-y-auto">{children}</div>
    </section>
  );
}

function EmptyColumn({ children }: { children: ReactNode }) {
  return <p className="px-1 py-6 text-center text-xs text-muted-foreground">{children}</p>;
}

/* Full-width Open row: the id as a first column, the business-value task as a
 * single line, and quick queue + overflow actions. Remaining technical fields
 * live behind the detail overlay. */
function OpenRow({
  row,
  menu,
  onOpen,
  onQueue,
}: {
  row: TriageRow;
  menu: ReactNode;
  onOpen: () => void;
  onQueue: () => void;
}) {
  const t = useTranslations("Superadmin.development");
  return (
    <div className="flex items-center gap-2 border-b px-3 py-2.5 last:border-b-0">
      <span className="w-16 shrink-0 font-mono text-xs tabular-nums text-muted-foreground">{row.id}</span>
      <button
        type="button"
        onClick={onOpen}
        className="min-w-0 flex-1 text-start"
        aria-label={t("viewDetails")}
        title={row.task}
      >
        <p className="truncate text-sm font-medium">{row.task}</p>
      </button>
      {menu}
      <Button size="sm" variant="outline" className="shrink-0" onClick={onQueue}>
        <ArrowRight className="me-1 h-4 w-4" />
        {t("queue")}
      </Button>
    </div>
  );
}

/* Compact one-liner used by the Queued and In progress lists. */
function RowOneLine({
  row,
  action,
  onOpen,
}: {
  row: TriageRow;
  action: ReactNode;
  onOpen: () => void;
}) {
  const t = useTranslations("Superadmin.development");
  return (
    <div className="flex items-center gap-2 border-b px-3 py-2 last:border-b-0">
      <span className="w-16 shrink-0 font-mono text-xs tabular-nums text-muted-foreground">{row.id}</span>
      <button
        type="button"
        onClick={onOpen}
        className="min-w-0 flex-1 text-start"
        aria-label={t("viewDetails")}
        title={row.task}
      >
        <p className="truncate text-sm">{row.task}</p>
      </button>
      {action}
    </div>
  );
}

export function DevelopmentPanel({ board, loading, error, retry, onAction }: { board: BacklogBoard | null; loading: boolean; error: string | null; retry: () => void; onAction: (payload: BacklogAction) => Promise<void> }) {
  const t = useTranslations("Superadmin.development");
  const [dialog, setDialog] = useState<{ kind: "add" } | { kind: "archive"; id: string; task: string } | { kind: "freeze"; id: string; task: string } | null>(null);
  const [options, setOptions] = useState<TriageOptions>(EMPTY_OPTIONS);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const rawRecents = useSyncExternalStore(subscribeRecents, readRecents, () => "");
  const recents = useMemo(() => parseRecent(rawRecents), [rawRecents]);

  const openRow = (id: string) => {
    setSelectedId(id);
    try {
      writeRecents(pushRecent(recents, id));
    } catch {
      /* storage unavailable — recents stay in-memory for this session */
    }
  };

  const safeAction = async (payload: BacklogAction): Promise<boolean> => {
    try { await onAction(payload); toast.success(t("saved")); return true; }
    catch (err) { toast.error(err instanceof Error ? err.message : t("saveFailed")); return false; }
  };

  if (loading) return <div className="space-y-3"><Skeleton className="h-40" /><Skeleton className="h-40" /></div>;
  if (error) return <StateError error={error} retry={retry} />;
  if (!board) return <div className="space-y-4"><div className="rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground"><Database className="mx-auto mb-2 h-8 w-8" />{t("empty")}</div><Button onClick={() => setDialog({ kind: "add" })}><Plus className="me-1 h-4 w-4" />{t("add")}</Button></div>;

  const rows = flattenBoard(board);
  const visible = triageRows(rows, options, board.epics, recents);
  const byKind = (kind: TriageRow["kind"]) => visible.filter((r) => r.kind === kind);
  const recentRows = recents
    .map((id) => rows.find((r) => r.id === id))
    .filter((r): r is TriageRow => !!r)
    .slice(0, 6);
  const selectedRow = selectedId ? rows.find((r) => r.id === selectedId) ?? null : null;

  const openFreeze = (row: TriageRow) => setDialog({ kind: "freeze", id: row.id, task: row.task });
  const openArchive = (row: TriageRow) => setDialog({ kind: "archive", id: row.id, task: row.task });

  const selectRow = (id: string) => openRow(id);

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-2 text-sm text-muted-foreground"><ListTodo className="h-4 w-4" />{t("subtitle")}</span>
        <Button size="sm" onClick={() => setDialog({ kind: "add" })}><Plus className="me-1 h-4 w-4" />{t("add")}</Button>
      </div>

      <BoardToolbar options={options} onChange={setOptions} epics={board.epics} shown={visible.length} total={rows.length} />

      {recentRows.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <span className="inline-flex items-center gap-1 font-medium"><History className="h-3.5 w-3.5" />{t("recentlyOpened")}</span>
          {recentRows.map((row) => (
            <button key={row.id} type="button" onClick={() => selectRow(row.id)} className="max-w-[16rem] truncate rounded-full border px-2 py-0.5 hover:bg-accent">
              {row.task}
            </button>
          ))}
        </div>
      )}

      {(options.query || options.epic || options.priority || options.status || options.continuationOnly) && visible.length === 0 ? (
        <div className="rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground">{t("noMatches")}</div>
      ) : (
      <div className="space-y-4">
        <Section title={t("open")} count={byKind("open").length} className="min-h-[50vh]">
          {byKind("open").length === 0 ? <EmptyColumn>{t("empty")}</EmptyColumn> : byKind("open").map((row) => (
            <OpenRow
              key={row.id}
              row={row}
              onOpen={() => openRow(row.id)}
              onQueue={() => void safeAction({ action: "queue", id: row.id })}
              menu={
                <CardMenu
                  id={row.id}
                  priority={row.priority}
                  epic={row.epic}
                  epics={board.epics}
                  withPriority
                  withEpic
                  withFreeze
                  withArchive
                  onAction={safeAction}
                  onFreeze={() => openFreeze(row)}
                  onArchive={() => openArchive(row)}
                />
              }
            />
          ))}
        </Section>

        <Section title={t("queued")} count={byKind("queued").length}>
          {byKind("queued").length === 0 ? <EmptyColumn>{t("empty")}</EmptyColumn> : byKind("queued").map((row) => (
            <RowOneLine
              key={row.id}
              row={row}
              onOpen={() => openRow(row.id)}
              action={<Button size="sm" onClick={() => void safeAction({ action: "take", id: row.id, handoff: `.agents/handoffs/${row.id}.md` })}>{t("start")}</Button>}
            />
          ))}
        </Section>

        <Section title={t("inProgress")} count={byKind("inprogress").length}>
          {byKind("inprogress").length === 0 ? <EmptyColumn>{t("empty")}</EmptyColumn> : byKind("inprogress").map((row) => (
            <RowOneLine
              key={row.id}
              row={row}
              onOpen={() => openRow(row.id)}
              action={<Button size="sm" variant="outline" onClick={() => openArchive(row)}><Check className="me-1 h-4 w-4" />{t("done")}</Button>}
            />
          ))}
        </Section>
      </div>
      )}

      <details className="rounded-lg border bg-muted/30">
        <summary className="cursor-pointer px-3 py-2 text-sm font-semibold">{t("done")} <Badge variant="secondary" className="ms-2">{byKind("archive").length}</Badge></summary>
        <div className="divide-y border-t">
          {byKind("archive").length === 0 ? <EmptyColumn>{t("empty")}</EmptyColumn> : byKind("archive").map((row) => (
            <button key={row.id} type="button" onClick={() => openRow(row.id)} className="flex w-full flex-wrap items-center gap-2 px-3 py-2 text-start hover:bg-accent">
              <span className="text-xs font-mono text-muted-foreground">{row.id}</span>
              <EpicBadge epicKey={row.epic} epics={board.epics} />
              <strong className="min-w-0 flex-1 text-sm font-medium">{row.task}</strong>
              {row.closed && <span className="break-words text-xs text-muted-foreground">{row.closed}</span>}
            </button>
          ))}
        </div>
      </details>

      {byKind("frozen").length > 0 && (
        <details className="rounded-lg border bg-muted/30">
          <summary className="cursor-pointer px-3 py-2 text-sm font-semibold">{t("frozen")} <Badge variant="secondary" className="ms-2">{byKind("frozen").length}</Badge></summary>
          <div className="divide-y border-t">
            {byKind("frozen").map((row) => (
              <div key={row.id} className="flex flex-wrap items-center gap-2 px-3 py-2">
                <span className="text-xs font-mono text-muted-foreground">{row.id}</span>
                <EpicBadge epicKey={row.epic} epics={board.epics} />
                <button type="button" onClick={() => openRow(row.id)} className="min-w-0 flex-1 text-start"><strong className="text-sm font-medium">{row.task}</strong></button>
                <Button size="sm" variant="ghost" onClick={() => openArchive(row)}><Check className="me-1 h-4 w-4" />{t("archive")}</Button>
              </div>
            ))}
          </div>
        </details>
      )}

      {board.epics.length > 0 && (
        <details className="rounded-lg border bg-muted/30">
          <summary className="cursor-pointer px-3 py-2 text-sm font-semibold">{t("epics")} <Badge variant="secondary" className="ms-2">{board.epics.length}</Badge></summary>
          <div className="divide-y border-t">
            {board.epics.map(epic => {
              const count = rows.filter(r => r.epic === epic.key && r.kind !== "archive").length;
              return (
                <div key={epic.key} className="px-3 py-2">
                  <div className="flex items-center gap-2"><strong className="text-sm">{epic.label}</strong><span className="text-xs font-mono text-muted-foreground">{epic.key}</span><Badge variant="outline" className="ms-auto">{count}</Badge></div>
                  {epic.goal && <p className="text-xs text-muted-foreground">{epic.goal}</p>}
                </div>
              );
            })}
          </div>
        </details>
      )}

      <RowDetailDialog
        row={selectedRow}
        epics={board.epics}
        related={selectedRow ? relatedByEpic(selectedRow, rows) : []}
        onOpenChange={(open) => { if (!open) setSelectedId(null); }}
        onAction={safeAction}
        onArchive={openArchive}
        onFreeze={openFreeze}
        onSelect={selectRow}
      />

      <AddDialog epics={board.epics} open={dialog?.kind === "add"} onOpenChange={() => setDialog(null)} onAction={safeAction} />
      <ArchiveDialog id={dialog?.kind === "archive" ? dialog.id : ""} task={dialog?.kind === "archive" ? dialog.task : ""} open={dialog?.kind === "archive"} onOpenChange={() => setDialog(null)} onAction={safeAction} />
      <FreezeDialog id={dialog?.kind === "freeze" ? dialog.id : ""} task={dialog?.kind === "freeze" ? dialog.task : ""} open={dialog?.kind === "freeze"} onOpenChange={() => setDialog(null)} onAction={safeAction} />
    </div>
  );
}
