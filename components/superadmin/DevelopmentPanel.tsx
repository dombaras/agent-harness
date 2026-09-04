"use client";

import { useState, type ReactNode } from "react";
import { ArrowRight, Check, Database, ExternalLink, ListTodo, MoreHorizontal, Plus, Snowflake } from "lucide-react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { StateError } from "@/components/superadmin/StateError";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuRadioGroup,
  DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent,
  DropdownMenuSubTrigger, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

export interface BacklogBoard {
  epics: { key: string; label: string; goal: string }[];
  active: string[];
  inprogress: { id: string; epic: string; task: string; handoff: string }[];
  queued: { id: string; priority: string; epic: string; task: string; evidence: string }[];
  open: { id: string; priority: string; epic: string; task: string; evidence: string }[];
  frozen: { id: string; epic: string; task: string; condition: string }[];
  archive: { id: string; epic: string; task: string; closed: string }[];
}

export type BacklogAction = {
  action: "add" | "take" | "queue" | "archive" | "freeze" | "priority" | "epic";
  id?: string; priority?: string; task?: string; evidence?: string; handoff?: string; why?: string; reopen?: string; closed?: string; epic?: string; to?: string;
};

type ActionFn = (payload: BacklogAction) => Promise<boolean>;

const PRIORITY_TONE: Record<string, string> = {
  P1: "border-red-500/40 bg-red-500/10 text-red-700 dark:text-red-400",
  P2: "border-orange-500/40 bg-orange-500/10 text-orange-700 dark:text-orange-400",
  P3: "border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-400",
  P4: "border-slate-400/40 bg-slate-400/10 text-slate-600 dark:text-slate-400",
};

function epicName(epicKey: string, epics: BacklogBoard["epics"]) {
  if (!epicKey || epicKey === "?") return null;
  return epics.find(e => e.key === epicKey)?.label ?? epicKey;
}

function PriorityBadge({ p }: { p: string }) {
  return <Badge variant="outline" className={PRIORITY_TONE[p] ?? PRIORITY_TONE.P4}>{p}</Badge>;
}

function EpicBadge({ epicKey, epics }: { epicKey: string; epics: BacklogBoard["epics"] }) {
  const label = epicName(epicKey, epics);
  if (!label) return null;
  return <Badge variant="secondary" className="me-auto">{label}</Badge>;
}

function Column({ title, count, children }: { title: string; count: number; children: ReactNode }) {
  return (
    <div className="flex flex-col rounded-lg border bg-muted/30">
      <div className="flex items-center gap-2 border-b px-3 py-2">
        <h3 className="text-sm font-semibold">{title}</h3>
        <Badge variant="secondary" className="ms-auto">{count}</Badge>
      </div>
      <div className="flex-1 space-y-2 overflow-y-auto p-2" style={{ maxHeight: "70vh" }}>
        {children}
      </div>
    </div>
  );
}

function EmptyColumn({ children }: { children: ReactNode }) {
  return <p className="px-1 py-6 text-center text-xs text-muted-foreground">{children}</p>;
}

function CardMenu({ id, priority, epic, epics, withPriority, withEpic, withFreeze, withArchive, onAction, onFreeze, onArchive }: {
  id: string; priority: string; epic: string; epics: BacklogBoard["epics"];
  withPriority: boolean; withEpic: boolean; withFreeze: boolean; withArchive: boolean;
  onAction: ActionFn; onFreeze: () => void; onArchive: () => void;
}) {
  const t = useTranslations("Superadmin.development");
  const hasSubmenu = withPriority || withEpic;
  const hasActions = withFreeze || withArchive;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon" className="h-8 w-8 shrink-0">
          <MoreHorizontal className="h-4 w-4" />
          <span className="sr-only">{t("more")}</span>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {withPriority && (
          <DropdownMenuSub>
            <DropdownMenuSubTrigger>{t("setPriority")}</DropdownMenuSubTrigger>
            <DropdownMenuSubContent>
              <DropdownMenuRadioGroup value={priority} onValueChange={v => void onAction({ action: "priority", id, priority: v })}>
                {["P1", "P2", "P3", "P4"].map(p => <DropdownMenuRadioItem key={p} value={p}>{p}</DropdownMenuRadioItem>)}
              </DropdownMenuRadioGroup>
            </DropdownMenuSubContent>
          </DropdownMenuSub>
        )}
        {withEpic && (
          <DropdownMenuSub>
            <DropdownMenuSubTrigger>{t("assignEpic")}</DropdownMenuSubTrigger>
            <DropdownMenuSubContent>
              <DropdownMenuRadioGroup value={epic} onValueChange={v => void onAction({ action: "epic", id, to: v })}>
                <DropdownMenuRadioItem value="?">{t("unassigned")}</DropdownMenuRadioItem>
                {epics.map(e => <DropdownMenuRadioItem key={e.key} value={e.key}>{e.label}</DropdownMenuRadioItem>)}
              </DropdownMenuRadioGroup>
            </DropdownMenuSubContent>
          </DropdownMenuSub>
        )}
        {hasSubmenu && hasActions && <DropdownMenuSeparator />}
        {withFreeze && <DropdownMenuItem onSelect={onFreeze}><Snowflake className="me-2 h-4 w-4" />{t("freeze")}</DropdownMenuItem>}
        {withArchive && <DropdownMenuItem onSelect={onArchive}><Check className="me-2 h-4 w-4" />{t("archive")}</DropdownMenuItem>}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function CardShell({ children }: { children: ReactNode }) {
  return <div className="space-y-2 rounded-lg border bg-card p-3">{children}</div>;
}

function AddDialog({ epics, open, onOpenChange, onAction }: { epics: BacklogBoard["epics"]; open: boolean; onOpenChange: (o: boolean) => void; onAction: ActionFn }) {
  const t = useTranslations("Superadmin.development");
  const [task, setTask] = useState("");
  const [priority, setPriority] = useState("P3");
  const [evidence, setEvidence] = useState("");
  const [epic, setEpic] = useState("?");
  const submit = async () => {
    if (!task.trim()) return;
    if (await onAction({ action: "add", task: task.trim(), priority, evidence: evidence.trim() || undefined, epic })) {
      setTask(""); setEvidence(""); setEpic("?"); setPriority("P3");
      onOpenChange(false);
    }
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("addItem")}</DialogTitle>
          <DialogDescription>{t("addItemDesc")}</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <label className="space-y-1 text-sm"><span>{t("task")}</span><Input autoFocus required value={task} onChange={e => setTask(e.target.value)} onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); void submit(); } }} /></label>
          <div className="grid gap-3 sm:grid-cols-3">
            <label className="space-y-1 text-sm"><span>{t("priority")}</span><select value={priority} onChange={e => setPriority(e.target.value)} className="h-10 rounded-md border bg-background px-3 text-sm"><option>P1</option><option>P2</option><option>P3</option><option>P4</option></select></label>
            <label className="space-y-1 text-sm"><span>{t("epic")}</span><select aria-label={t("selectEpic")} value={epic} onChange={e => setEpic(e.target.value)} className="h-10 rounded-md border bg-background px-3 text-sm"><option value="?">{t("unassigned")}</option>{epics.map(e => <option key={e.key} value={e.key}>{e.label}</option>)}</select></label>
            <label className="space-y-1 text-sm"><span>{t("evidence")}</span><Input value={evidence} onChange={e => setEvidence(e.target.value)} /></label>
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>{t("cancel")}</Button>
          <Button onClick={() => void submit()} disabled={!task.trim()}>{t("add")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ArchiveDialog({ id, task, open, onOpenChange, onAction }: { id: string; task: string; open: boolean; onOpenChange: (o: boolean) => void; onAction: ActionFn }) {
  const t = useTranslations("Superadmin.development");
  const [closed, setClosed] = useState("");
  const submit = async () => {
    if (await onAction({ action: "archive", id, closed: closed.trim() || undefined })) {
      setClosed("");
      onOpenChange(false);
    }
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("archive")}</DialogTitle>
          <DialogDescription>{task}</DialogDescription>
        </DialogHeader>
        <label className="space-y-1 text-sm"><span>{t("closedNote")}</span><Input placeholder={t("closedNote")} value={closed} onChange={e => setClosed(e.target.value)} onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); void submit(); } }} /></label>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>{t("cancel")}</Button>
          <Button onClick={() => void submit()}>{t("archive")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function FreezeDialog({ id, task, open, onOpenChange, onAction }: { id: string; task: string; open: boolean; onOpenChange: (o: boolean) => void; onAction: ActionFn }) {
  const t = useTranslations("Superadmin.development");
  const [why, setWhy] = useState("");
  const [reopen, setReopen] = useState("");
  const submit = async () => {
    if (!why.trim() || !reopen.trim()) return;
    if (await onAction({ action: "freeze", id, why: why.trim(), reopen: reopen.trim() })) {
      setWhy(""); setReopen("");
      onOpenChange(false);
    }
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("freeze")}</DialogTitle>
          <DialogDescription>{task}</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <label className="space-y-1 text-sm"><span>{t("why")}</span><Input value={why} onChange={e => setWhy(e.target.value)} /></label>
          <label className="space-y-1 text-sm"><span>{t("reopen")}</span><Input value={reopen} onChange={e => setReopen(e.target.value)} /></label>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>{t("cancel")}</Button>
          <Button onClick={() => void submit()} disabled={!why.trim() || !reopen.trim()}>{t("freeze")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function DevelopmentPanel({ board, loading, error, retry, onAction }: { board: BacklogBoard | null; loading: boolean; error: string | null; retry: () => void; onAction: (payload: BacklogAction) => Promise<void> }) {
  const t = useTranslations("Superadmin.development");
  const [dialog, setDialog] = useState<{ kind: "add" } | { kind: "archive"; id: string; task: string } | { kind: "freeze"; id: string; task: string } | null>(null);

  const safeAction = async (payload: BacklogAction): Promise<boolean> => {
    try { await onAction(payload); toast.success(t("saved")); return true; }
    catch (err) { toast.error(err instanceof Error ? err.message : t("saveFailed")); return false; }
  };

  if (loading) return <div className="space-y-3"><Skeleton className="h-40" /><Skeleton className="h-40" /></div>;
  if (error) return <StateError error={error} retry={retry} />;
  if (!board) return <div className="space-y-4"><div className="rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground"><Database className="mx-auto mb-2 h-8 w-8" />{t("empty")}</div><Button onClick={() => setDialog({ kind: "add" })}><Plus className="me-1 h-4 w-4" />{t("add")}</Button></div>;

  const openFreeze = (id: string, task: string) => setDialog({ kind: "freeze", id, task });
  const openArchive = (id: string, task: string) => setDialog({ kind: "archive", id, task });

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-2 text-sm text-muted-foreground"><ListTodo className="h-4 w-4" />{t("subtitle")}</span>
        <Button size="sm" onClick={() => setDialog({ kind: "add" })}><Plus className="me-1 h-4 w-4" />{t("add")}</Button>
      </div>

      <div className="grid gap-4 md:grid-cols-3">
        <Column title={t("open")} count={board.open.length}>
          {board.open.length === 0 ? <EmptyColumn>{t("empty")}</EmptyColumn> : board.open.map(row => (
            <CardShell key={row.id}>
              <div className="flex items-center gap-2">
                <PriorityBadge p={row.priority} />
                <span className="text-xs font-mono text-muted-foreground">{row.id}</span>
                <EpicBadge epicKey={row.epic} epics={board.epics} />
                <CardMenu id={row.id} priority={row.priority} epic={row.epic} epics={board.epics} withPriority withEpic withFreeze withArchive onAction={safeAction} onFreeze={() => openFreeze(row.id, row.task)} onArchive={() => openArchive(row.id, row.task)} />
              </div>
              <p className="text-sm font-medium text-start">{row.task}</p>
              {row.evidence && row.evidence !== "?" && <p className="break-words text-xs text-muted-foreground">{t("evidence")}: {row.evidence}</p>}
              <Button size="sm" variant="outline" className="w-full" onClick={() => void safeAction({ action: "queue", id: row.id })}><ArrowRight className="me-1 h-4 w-4" />{t("queue")}</Button>
            </CardShell>
          ))}
        </Column>

        <Column title={t("queued")} count={board.queued.length}>
          {board.queued.length === 0 ? <EmptyColumn>{t("empty")}</EmptyColumn> : board.queued.map(row => (
            <CardShell key={row.id}>
              <div className="flex items-center gap-2">
                <PriorityBadge p={row.priority} />
                <span className="text-xs font-mono text-muted-foreground">{row.id}</span>
                <EpicBadge epicKey={row.epic} epics={board.epics} />
                <CardMenu id={row.id} priority={row.priority} epic={row.epic} epics={board.epics} withPriority withEpic withFreeze withArchive onAction={safeAction} onFreeze={() => openFreeze(row.id, row.task)} onArchive={() => openArchive(row.id, row.task)} />
              </div>
              <p className="text-sm font-medium text-start">{row.task}</p>
              {row.evidence && row.evidence !== "?" && <p className="break-words text-xs text-muted-foreground">{t("evidence")}: {row.evidence}</p>}
              <Button size="sm" className="w-full" onClick={() => void safeAction({ action: "take", id: row.id, handoff: `.agents/handoffs/${row.id}.md` })}>{t("start")}</Button>
            </CardShell>
          ))}
        </Column>

        <Column title={t("inProgress")} count={board.inprogress.length}>
          {board.inprogress.length === 0 ? <EmptyColumn>{t("empty")}</EmptyColumn> : board.inprogress.map(row => (
            <CardShell key={row.id}>
              <div className="flex items-center gap-2">
                <span className="text-xs font-mono text-muted-foreground">{row.id}</span>
                <EpicBadge epicKey={row.epic} epics={board.epics} />
                <CardMenu id={row.id} priority="?" epic={row.epic} epics={board.epics} withPriority={false} withEpic withFreeze withArchive onAction={safeAction} onFreeze={() => openFreeze(row.id, row.task)} onArchive={() => openArchive(row.id, row.task)} />
              </div>
              <p className="text-sm font-medium text-start">{row.task}</p>
              {row.handoff && row.handoff !== "?" && <p className="break-words text-xs text-muted-foreground"><ExternalLink className="me-1 inline h-3 w-3" />{row.handoff}</p>}
              <Button size="sm" variant="outline" className="w-full" onClick={() => openArchive(row.id, row.task)}><Check className="me-1 h-4 w-4" />{t("done")}</Button>
            </CardShell>
          ))}
        </Column>

      </div>

      <details className="rounded-lg border bg-muted/30">
        <summary className="cursor-pointer px-3 py-2 text-sm font-semibold">{t("done")} <Badge variant="secondary" className="ms-2">{board.archive.length}</Badge></summary>
        <div className="divide-y border-t">
          {board.archive.length === 0 ? <EmptyColumn>{t("empty")}</EmptyColumn> : [...board.archive].reverse().map(row => (
            <div key={row.id} className="flex flex-wrap items-center gap-2 px-3 py-2">
              <span className="text-xs font-mono text-muted-foreground">{row.id}</span>
              <EpicBadge epicKey={row.epic} epics={board.epics} />
              <strong className="min-w-0 flex-1 text-sm font-medium text-start">{row.task}</strong>
              {row.closed && <span className="break-words text-xs text-muted-foreground">{row.closed}</span>}
            </div>
          ))}
        </div>
      </details>

      {board.frozen.length > 0 && (
        <details className="rounded-lg border bg-muted/30">
          <summary className="cursor-pointer px-3 py-2 text-sm font-semibold">{t("frozen")} <Badge variant="secondary" className="ms-2">{board.frozen.length}</Badge></summary>
          <div className="divide-y border-t">
            {board.frozen.map(row => (
              <div key={row.id} className="flex flex-wrap items-center gap-2 px-3 py-2">
                <span className="text-xs font-mono text-muted-foreground">{row.id}</span>
                <EpicBadge epicKey={row.epic} epics={board.epics} />
                <strong className="min-w-0 flex-1 text-sm font-medium text-start">{row.task}</strong>
                <Button size="sm" variant="ghost" onClick={() => openArchive(row.id, row.task)}><Check className="me-1 h-4 w-4" />{t("archive")}</Button>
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
              const count = board.open.filter(r => r.epic === epic.key).length + board.queued.filter(r => r.epic === epic.key).length + board.inprogress.filter(r => r.epic === epic.key).length;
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

      <AddDialog epics={board.epics} open={dialog?.kind === "add"} onOpenChange={() => setDialog(null)} onAction={safeAction} />
      <ArchiveDialog id={dialog?.kind === "archive" ? dialog.id : ""} task={dialog?.kind === "archive" ? dialog.task : ""} open={dialog?.kind === "archive"} onOpenChange={() => setDialog(null)} onAction={safeAction} />
      <FreezeDialog id={dialog?.kind === "freeze" ? dialog.id : ""} task={dialog?.kind === "freeze" ? dialog.task : ""} open={dialog?.kind === "freeze"} onOpenChange={() => setDialog(null)} onAction={safeAction} />
    </div>
  );
}
