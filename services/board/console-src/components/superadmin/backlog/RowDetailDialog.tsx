"use client";

import { ArrowRight, Check, ExternalLink, ListTodo, Snowflake } from "lucide-react";
import { useTranslations } from "next-intl";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type { BacklogAction } from "@/components/superadmin/backlog/types";
import { epicLabel, type BoardEpic, type TriageRow } from "@/lib/backlog-view";

const KIND_LABEL: Record<TriageRow["kind"], string> = {
  open: "open",
  queued: "queued",
  inprogress: "inProgress",
  frozen: "frozen",
  archive: "archive",
};

const PRIORITY_TONE: Record<string, string> = {
  P1: "border-red-500/40 bg-red-500/10 text-red-700 dark:text-red-400",
  P2: "border-orange-500/40 bg-orange-500/10 text-orange-700 dark:text-orange-400",
  P3: "border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-400",
  P4: "border-slate-400/40 bg-slate-400/10 text-slate-600 dark:text-slate-400",
};

export interface RowDetailProps {
  row: TriageRow;
  epics: BoardEpic[];
  related: TriageRow[];
  onAction: (payload: BacklogAction) => Promise<unknown>;
  onArchive: (row: TriageRow) => void;
  onFreeze: (row: TriageRow) => void;
  onSelect: (id: string) => void;
}

/* Presentational body of the detail dialog — no Radix portal, so it renders
 * headlessly (the render test mounts it to prove the field/related output). */
export function RowDetailBody({ row, epics, related, onAction, onArchive, onFreeze, onSelect }: RowDetailProps) {
  const t = useTranslations("Superadmin.development");
  const label = epicLabel(row.epic, epics);

  const field = (name: string, value: string) =>
    value && value !== "?" ? (
      <div className="space-y-0.5">
        <p className="text-xs font-medium text-muted-foreground">{name}</p>
        <p className="break-words text-sm">{value}</p>
      </div>
    ) : null;

  return (
    <>
      <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-start">
            <span className="font-mono text-sm text-muted-foreground">{row.id}</span>
            <Badge variant="outline" className={PRIORITY_TONE[row.priority] ?? PRIORITY_TONE.P4}>
              {row.priority}
            </Badge>
            <Badge variant="secondary">{t(KIND_LABEL[row.kind])}</Badge>
          </DialogTitle>
          <DialogDescription className="text-start text-sm text-foreground">{row.task}</DialogDescription>
        </DialogHeader>

        <div className="space-y-3">
          {label && (
            <div className="space-y-0.5">
              <p className="text-xs font-medium text-muted-foreground">{t("epic")}</p>
              <p className="text-sm">{label}</p>
            </div>
          )}
          {field(t("evidence"), row.evidence)}
          {field(t("closedNote"), row.closed)}
          {field(t("reopen"), row.condition)}
          {field(t("handoff"), row.handoff)}
        </div>

        {related.length > 0 && (
          <div className="space-y-1 rounded-md border bg-muted/30 p-2">
            <p className="flex items-center gap-1 text-xs font-medium text-muted-foreground">
              <ListTodo className="h-3.5 w-3.5" />
              {t("relatedItems", { epic: label })}
            </p>
            <div className="space-y-1">
              {related.slice(0, 6).map((r) => (
                <button
                  key={r.id}
                  type="button"
                  onClick={() => onSelect(r.id)}
                  className="flex w-full items-center gap-2 rounded px-1 py-0.5 text-start hover:bg-accent"
                >
                  <span className="font-mono text-xs text-muted-foreground">{r.id}</span>
                  <span className="truncate text-xs">{r.task}</span>
                </button>
              ))}
            </div>
          </div>
        )}

        <div className="flex flex-wrap items-center gap-2">
          {row.kind === "open" && (
            <Button size="sm" onClick={() => void onAction({ action: "queue", id: row.id })}>
              <ArrowRight className="me-1 h-4 w-4" />
              {t("queue")}
            </Button>
          )}
          {row.kind === "queued" && (
            <Button
              size="sm"
              onClick={() => void onAction({ action: "take", id: row.id, handoff: `.agents/handoffs/${row.id}.md` })}
            >
              {t("start")}
            </Button>
          )}
          {row.kind === "inprogress" && (
            <Button size="sm" variant="outline" onClick={() => onArchive(row)}>
              <Check className="me-1 h-4 w-4" />
              {t("done")}
            </Button>
          )}
          {(row.kind === "open" || row.kind === "queued" || row.kind === "inprogress") && (
            <Button size="sm" variant="outline" onClick={() => onFreeze(row)}>
              <Snowflake className="me-1 h-4 w-4" />
              {t("freeze")}
            </Button>
          )}
          {row.kind !== "archive" && (
            <Button size="sm" variant="ghost" onClick={() => onArchive(row)}>
              <Check className="me-1 h-4 w-4" />
              {t("archive")}
            </Button>
          )}
          {row.handoff && row.handoff !== "?" && (
            <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
              <ExternalLink className="h-3 w-3" />
              {row.handoff}
            </span>
          )}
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
    <Dialog open={!!row} onOpenChange={onOpenChange}>
      <DialogContent>{row && <RowDetailBody row={row} {...body} />}</DialogContent>
    </Dialog>
  );
}
