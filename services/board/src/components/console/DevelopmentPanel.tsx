"use client";

import { useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import { Badge, Button, Icon, Skeleton } from "@/components/console/primitives";
import { toast } from "@/components/console/toast";
import { S } from "@/components/console/strings";
import { CardMenu } from "./backlog/CardMenu";
import { AddDialog } from "./backlog/AddDialog";
import { ArchiveDialog } from "./backlog/ArchiveDialog";
import { FreezeDialog } from "./backlog/FreezeDialog";
import { BoardToolbar } from "./backlog/BoardToolbar";
import { RowDetailDialog } from "./backlog/RowDetailDialog";
import type { ActionFn, BoardAction, BacklogBoard } from "./backlog/types";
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

export type { BoardAction, BacklogBoard } from "./backlog/types";

const RECENTS_EVENT = "console-backlog-recents";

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

/** Append an opened row id to the recents list; storage may be unavailable. */
function rememberRow(id: string) {
  try {
    writeRecents(pushRecent(parseRecent(readRecents()), id));
  } catch {
    /* storage unavailable — recents stay in-memory for this session */
  }
}

function EpicBadge({ epicKey, epics }: { epicKey: string; epics: BacklogBoard["epics"] }) {
  const label = epicLabel(epicKey, epics);
  if (!label) return null;
  return <Badge variant="secondary">{label}</Badge>;
}

function Section({
  title,
  count,
  children,
}: {
  title: string;
  count: number;
  children: ReactNode;
}) {
  return (
    <section className="c-board-section">
      <div className="c-board-head">
        <h3>{title}</h3>
        <Badge variant="secondary" className="c-ms-auto">
          {count}
        </Badge>
      </div>
      <div className="c-board-list">{children}</div>
    </section>
  );
}

function EmptyColumn({ children }: { children: ReactNode }) {
  return <p className="c-muted c-small" style={{ margin: 0, padding: "20px 8px", textAlign: "center" }}>{children}</p>;
}

function OpenRow({
  row,
  menu,
  onOpen,
  onQueue,
  busy,
}: {
  row: TriageRow;
  menu: ReactNode;
  onOpen: () => void;
  onQueue: () => void;
  busy: boolean;
}) {
  const t = S.development;
  return (
    <div className="c-rowitem">
      <span className="c-rowitem-id">{row.id}</span>
      <button type="button" onClick={onOpen} className="c-rowitem-main" aria-label={t.viewDetails} title={row.task}>
        <p className="c-rowitem-task c-truncate">{row.task}</p>
      </button>
      {menu}
      <Button size="sm" variant="outline" onClick={onQueue} disabled={busy}>
        <Icon name="arrow-right" />
        {t.queue}
      </Button>
    </div>
  );
}

function RowOneLine({ row, action, onOpen }: { row: TriageRow; action: ReactNode; onOpen: () => void }) {
  const t = S.development;
  return (
    <div className="c-rowitem">
      <span className="c-rowitem-id">{row.id}</span>
      <button type="button" onClick={onOpen} className="c-rowitem-main" aria-label={t.viewDetails} title={row.task}>
        <p className="c-rowitem-task c-rowitem-task--plain c-truncate">{row.task}</p>
      </button>
      {action}
    </div>
  );
}

export function DevelopmentPanel({
  board,
  loading,
  error,
  retry,
  onAction,
  onCreate,
  focusId,
  onFocusHandled,
}: {
  board: BacklogBoard | null;
  loading: boolean;
  error: string | null;
  retry: () => void;
  onAction: ActionFn;
  onCreate: (payload: BoardAction) => Promise<boolean>;
  /** A feature id requested by another view (e.g. the agent loop). */
  focusId?: string | null;
  /** Called once the focus id has been applied, so the shell can clear it. */
  onFocusHandled?: () => void;
}) {
  const t = S.development;
  const [dialog, setDialog] = useState<
    { kind: "add" } | { kind: "archive"; id: string; task: string } | { kind: "freeze"; id: string; task: string } | null
  >(null);
  const [options, setOptions] = useState<TriageOptions>(EMPTY_OPTIONS);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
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

  /* Cross-link from another view: open the requested row once per request.
   * The latest recents are read from storage so this effect needs no recents
   * dependency (which would re-open the row whenever recents change). */
  useEffect(() => {
    if (!focusId) return;
    setSelectedId(focusId);
    try {
      writeRecents(pushRecent(parseRecent(readRecents()), focusId));
    } catch {
      /* storage unavailable — the selection still applies */
    }
    onFocusHandled?.();
  }, [focusId, onFocusHandled]);

  /* One in-flight mutation at a time: row commands are idempotent, but the
   * guard keeps a double-click from firing two POSTs (and two toasts). */
  const action = async (payload: BoardAction): Promise<boolean> => {
    if (busy) return false;
    setBusy(true);
    try {
      await onAction(payload);
      toast.success(t.saved);
      return true;
    } catch (caught) {
      toast.error(caught instanceof Error ? caught.message : t.saveFailed);
      return false;
    } finally {
      setBusy(false);
    }
  };

  const add = async (payload: BoardAction): Promise<boolean> => {
    if (busy) return false;
    setBusy(true);
    try {
      await onCreate(payload);
      toast.success(t.saved);
      return true;
    } catch (caught) {
      toast.error(caught instanceof Error ? caught.message : t.saveFailed);
      return false;
    } finally {
      setBusy(false);
    }
  };

  if (loading) {
    return (
      <div className="c-stack">
        <Skeleton className="c-skeleton" />
        <Skeleton className="c-skeleton" />
      </div>
    );
  }

  if (error) {
    return (
      <div className="c-alert c-alert--danger" role="alert">
        <Icon name="alert" />
        <div className="c-stack c-stack--sm" style={{ gap: 6 }}>
          <p>{error}</p>
          <div>
            <Button size="sm" variant="outline" onClick={retry}>
              {S.testingHealth.refresh}
            </Button>
          </div>
        </div>
      </div>
    );
  }

  if (!board) {
    return (
      <div className="c-stack">
        <div className="c-empty">
          <Icon name="database" />
          <p>{t.empty}</p>
        </div>
        <div>
          <Button onClick={() => setDialog({ kind: "add" })} disabled={busy}>
            <Icon name="plus" />
            {t.add}
          </Button>
        </div>
      </div>
    );
  }

  const rows = flattenBoard(board);
  const visible = triageRows(rows, options, board.epics, recents);
  const byKind = (kind: TriageRow["kind"]) => visible.filter((row) => row.kind === kind);
  const recentRows = recents
    .map((id) => rows.find((row) => row.id === id))
    .filter((row): row is TriageRow => !!row)
    .slice(0, 6);
  const selectedRow = selectedId ? rows.find((row) => row.id === selectedId) ?? null : null;

  const openFreeze = (row: TriageRow) => setDialog({ kind: "freeze", id: row.id, task: row.task });
  const openArchive = (row: TriageRow) => setDialog({ kind: "archive", id: row.id, task: row.task });
  const selectRow = (id: string) => openRow(id);

  return (
    <div className="c-stack">
      <div className="c-spread">
        <span className="c-row c-small c-muted">
          <Icon name="list" />
          {t.subtitle}
        </span>
        <Button size="sm" onClick={() => setDialog({ kind: "add" })} disabled={busy}>
          <Icon name="plus" />
          {t.add}
        </Button>
      </div>

      <BoardToolbar options={options} onChange={setOptions} epics={board.epics} shown={visible.length} total={rows.length} />

      {recentRows.length > 0 ? (
        <div className="c-recents">
          <span className="c-row" style={{ gap: 4, fontWeight: 500 }}>
            <Icon name="history" />
            {t.recentlyOpened}
          </span>
          {recentRows.map((row) => (
            <button key={row.id} type="button" onClick={() => selectRow(row.id)} className="c-recent-chip">
              {row.task}
            </button>
          ))}
        </div>
      ) : null}

      {(options.query || options.epic || options.priority || options.status || options.continuationOnly) &&
      visible.length === 0 ? (
        <div className="c-empty">{t.noMatches}</div>
      ) : (
        <div className="c-stack">
          <Section title={t.open} count={byKind("open").length}>
            {byKind("open").length === 0 ? (
              <EmptyColumn>{t.empty}</EmptyColumn>
            ) : (
              byKind("open").map((row) => (
                <OpenRow
                  key={row.id}
                  row={row}
                  busy={busy}
                  onOpen={() => openRow(row.id)}
                  onQueue={() => void action({ action: "queue", id: row.id })}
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
                      onAction={action}
                      onFreeze={() => openFreeze(row)}
                      onArchive={() => openArchive(row)}
                    />
                  }
                />
              ))
            )}
          </Section>

          <Section title={t.queued} count={byKind("queued").length}>
            {byKind("queued").length === 0 ? (
              <EmptyColumn>{t.empty}</EmptyColumn>
            ) : (
              byKind("queued").map((row) => (
                <RowOneLine
                  key={row.id}
                  row={row}
                  onOpen={() => openRow(row.id)}
                  action={
                    <Button
                      size="sm"
                      disabled={busy}
                      onClick={() =>
                        void action({ action: "take", id: row.id, handoff: `.agents/handoffs/${row.id}.md` })
                      }
                    >
                      {t.start}
                    </Button>
                  }
                />
              ))
            )}
          </Section>

          <Section title={t.inProgress} count={byKind("inprogress").length}>
            {byKind("inprogress").length === 0 ? (
              <EmptyColumn>{t.empty}</EmptyColumn>
            ) : (
              byKind("inprogress").map((row) => (
                <RowOneLine
                  key={row.id}
                  row={row}
                  onOpen={() => openRow(row.id)}
                  action={
                    <Button size="sm" variant="outline" onClick={() => openArchive(row)} disabled={busy}>
                      <Icon name="check" />
                      {t.done}
                    </Button>
                  }
                />
              ))
            )}
          </Section>
        </div>
      )}

      <details className="c-details">
        <summary>
          {t.done}{" "}
          <Badge variant="secondary" className="c-ms-auto">
            {byKind("archive").length}
          </Badge>
        </summary>
        <div className="c-details-body">
          {byKind("archive").length === 0 ? (
            <EmptyColumn>{t.empty}</EmptyColumn>
          ) : (
            byKind("archive").map((row) => (
              <button
                key={row.id}
                type="button"
                onClick={() => openRow(row.id)}
                className="c-rowitem"
                style={{ width: "100%", textAlign: "start", border: 0, background: "transparent", font: "inherit" }}
              >
                <span className="c-mono c-small c-muted">{row.id}</span>
                <EpicBadge epicKey={row.epic} epics={board.epics} />
                <strong className="c-truncate c-small" style={{ flex: 1 }}>
                  {row.task}
                </strong>
                {row.closed ? <span className="c-small c-muted c-break">{row.closed}</span> : null}
              </button>
            ))
          )}
        </div>
      </details>

      {byKind("frozen").length > 0 ? (
        <details className="c-details">
          <summary>
            {t.frozen}{" "}
            <Badge variant="secondary">{byKind("frozen").length}</Badge>
          </summary>
          <div className="c-details-body">
            {byKind("frozen").map((row) => (
              <div key={row.id} className="c-rowitem">
                <span className="c-mono c-small c-muted">{row.id}</span>
                <EpicBadge epicKey={row.epic} epics={board.epics} />
                <button
                  type="button"
                  onClick={() => openRow(row.id)}
                  className="c-rowitem-main"
                  style={{ flex: 1 }}
                >
                  <strong className="c-small">{row.task}</strong>
                </button>
                <Button size="sm" variant="ghost" onClick={() => openArchive(row)} disabled={busy}>
                  <Icon name="check" />
                  {t.archive}
                </Button>
              </div>
            ))}
          </div>
        </details>
      ) : null}

      {board.epics.length > 0 ? (
        <details className="c-details">
          <summary>
            {t.epics}{" "}
            <Badge variant="secondary">{board.epics.length}</Badge>
          </summary>
          <div className="c-details-body">
            {board.epics.map((epic) => {
              const count = rows.filter((row) => row.epic === epic.key && row.kind !== "archive").length;
              return (
                <div key={epic.key} style={{ padding: "8px 12px" }}>
                  <div className="c-row">
                    <strong className="c-small">{epic.label}</strong>
                    <span className="c-mono c-small c-muted">{epic.key}</span>
                    <Badge variant="outline" className="c-ms-auto">
                      {count}
                    </Badge>
                  </div>
                  {epic.goal ? <p className="c-small c-muted" style={{ margin: "2px 0 0" }}>{epic.goal}</p> : null}
                </div>
              );
            })}
          </div>
        </details>
      ) : null}

      <RowDetailDialog
        row={selectedRow}
        epics={board.epics}
        related={selectedRow ? relatedByEpic(selectedRow, rows) : []}
        onOpenChange={(open) => {
          if (!open) setSelectedId(null);
        }}
        onAction={action}
        onArchive={openArchive}
        onFreeze={openFreeze}
        onSelect={selectRow}
      />

      <AddDialog
        epics={board.epics}
        open={dialog?.kind === "add"}
        busy={busy}
        onOpenChange={() => setDialog(null)}
        onAction={add}
      />
      <ArchiveDialog
        id={dialog?.kind === "archive" ? dialog.id : ""}
        task={dialog?.kind === "archive" ? dialog.task : ""}
        open={dialog?.kind === "archive"}
        busy={busy}
        onOpenChange={() => setDialog(null)}
        onAction={action}
      />
      <FreezeDialog
        id={dialog?.kind === "freeze" ? dialog.id : ""}
        task={dialog?.kind === "freeze" ? dialog.task : ""}
        open={dialog?.kind === "freeze"}
        busy={busy}
        onOpenChange={() => setDialog(null)}
        onAction={action}
      />
    </div>
  );
}
