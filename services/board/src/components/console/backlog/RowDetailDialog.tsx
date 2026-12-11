"use client";

import { Badge, Button, Dialog, Icon } from "@/components/console/primitives";
import { S, fmt } from "@/components/console/strings";
import type { BoardAction } from "./types";
import { epicLabel, type BoardEpic, type TriageRow } from "@/lib/backlog-view";

const KIND_LABEL: Record<TriageRow["kind"], string> = {
  open: S.development.open,
  queued: S.development.queued,
  inprogress: S.development.inProgress,
  frozen: S.development.frozen,
  archive: S.development.archive,
};

export interface RowDetailProps {
  row: TriageRow;
  epics: BoardEpic[];
  related: TriageRow[];
  onAction: (payload: BoardAction) => Promise<unknown>;
  onArchive: (row: TriageRow) => void;
  onFreeze: (row: TriageRow) => void;
  onSelect: (id: string) => void;
}

/* Presentational body of the detail dialog, mounted headlessly by tests. */
export function RowDetailBody({ row, epics, related, onAction, onArchive, onFreeze, onSelect }: RowDetailProps) {
  const t = S.development;
  const label = epicLabel(row.epic, epics);

  const field = (name: string, value: string) =>
    value && value !== "?" ? (
      <div className="c-detail-field">
        <p>{name}</p>
        <p>{value}</p>
      </div>
    ) : null;

  return (
    <>
      <div className="c-dialog-head">
        <h2 id="console-row-title">
          <span className="c-mono c-small c-muted">{row.id}</span>
          <Badge variant="outline" className={`c-badge--toned-${row.priority}`}>
            {row.priority}
          </Badge>
          <Badge variant="secondary">{KIND_LABEL[row.kind]}</Badge>
        </h2>
        <p style={{ color: "var(--c-fg)", fontSize: 14 }}>{row.task}</p>
      </div>

      <div className="c-detail-fields">
        {label ? (
          <div className="c-detail-field">
            <p>{t.epic}</p>
            <p>{label}</p>
          </div>
        ) : null}
        {field(t.evidence, row.evidence)}
        {field(t.closedNote, row.closed)}
        {field(t.reopen, row.condition)}
        {field(t.handoff, row.handoff)}
      </div>

      {related.length > 0 ? (
        <div className="c-related">
          <p className="c-small c-muted" style={{ margin: 0, display: "flex", alignItems: "center", gap: 4 }}>
            <Icon name="list" />
            {fmt(t.relatedItems, { epic: label })}
          </p>
          {related.slice(0, 6).map((entry) => (
            <button key={entry.id} type="button" className="c-related-row" onClick={() => onSelect(entry.id)}>
              <span className="c-mono c-small c-muted">{entry.id}</span>
              <span className="c-truncate c-small">{entry.task}</span>
            </button>
          ))}
        </div>
      ) : null}

      <div className="c-row">
        {row.kind === "archive" ? (
          <Button
            size="sm"
            variant="outline"
            onClick={() => void onAction({ action: "reopen", id: row.id, priority: row.priority })}
          >
            <Icon name="history" />
            {t.reopenAction}
          </Button>
        ) : null}
        {row.kind === "open" ? (
          <Button size="sm" onClick={() => void onAction({ action: "queue", id: row.id })}>
            <Icon name="arrow-right" />
            {t.queue}
          </Button>
        ) : null}
        {row.kind === "queued" ? (
          <Button size="sm" onClick={() => void onAction({ action: "take", id: row.id, handoff: `.agents/handoffs/${row.id}.md` })}>
            {t.start}
          </Button>
        ) : null}
        {row.kind === "inprogress" ? (
          <Button size="sm" variant="outline" onClick={() => onArchive(row)}>
            <Icon name="check" />
            {t.done}
          </Button>
        ) : null}
        {row.kind === "open" || row.kind === "queued" || row.kind === "inprogress" ? (
          <Button size="sm" variant="outline" onClick={() => onFreeze(row)}>
            <Icon name="snowflake" />
            {t.freeze}
          </Button>
        ) : null}
        {row.kind !== "archive" ? (
          <Button size="sm" variant="ghost" onClick={() => onArchive(row)}>
            <Icon name="check" />
            {t.archive}
          </Button>
        ) : null}
        {row.handoff && row.handoff !== "?" ? (
          <span className="c-row c-small c-muted" style={{ gap: 4 }}>
            <Icon name="external-link" />
            {row.handoff}
          </span>
        ) : null}
      </div>
    </>
  );
}

export function RowDetailDialog({
  row,
  onOpenChange,
  ...body
}: Omit<RowDetailProps, "row"> & { row: TriageRow | null; onOpenChange: (open: boolean) => void }) {
  return (
    <Dialog open={!!row} onOpenChange={onOpenChange} labelledBy="console-row-title">
      {row ? <RowDetailBody row={row} {...body} /> : null}
    </Dialog>
  );
}
