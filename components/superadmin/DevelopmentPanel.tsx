"use client";

import { useState } from "react";
import { Database, ExternalLink, ListTodo } from "lucide-react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { StateError } from "@/components/superadmin/StateError";

export interface BacklogBoard {
  active: string[];
  inprogress: { id: string; task: string; handoff: string }[];
  open: { id: string; priority: string; task: string; evidence: string }[];
  frozen: { id: string; task: string; condition: string }[];
  archive: { id: string; task: string; closed: string }[];
}

export type BacklogAction = {
  action: "add" | "take" | "archive" | "freeze" | "priority";
  id?: string; priority?: string; task?: string; evidence?: string; handoff?: string; why?: string; reopen?: string; closed?: string;
};

function AddForm({ onAction }: { onAction: (payload: BacklogAction) => Promise<void> }) {
  const t = useTranslations("Superadmin.development");
  const [task, setTask] = useState("");
  const [priority, setPriority] = useState("P3");
  const [evidence, setEvidence] = useState("");
  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!task.trim()) return;
    await onAction({ action: "add", task: task.trim(), priority, evidence: evidence.trim() || undefined });
    setTask(""); setEvidence("");
  };
  return <form onSubmit={submit} className="space-y-3 rounded-lg border bg-muted/20 p-4">
    <div className="flex items-center gap-2 font-medium"><ListTodo className="h-4 w-4" />{t("addItem")}</div>
    <div className="grid gap-3 md:grid-cols-[1fr_auto_auto]">
      <label className="space-y-1 text-sm"><span>{t("task")}</span><Input required value={task} onChange={e => setTask(e.target.value)} /></label>
      <label className="space-y-1 text-sm"><span>{t("priority")}</span><select value={priority} onChange={e => setPriority(e.target.value)} className="h-10 rounded-md border bg-background px-3 text-sm"><option>P1</option><option>P2</option><option>P3</option><option>P4</option></select></label>
      <label className="space-y-1 text-sm"><span>{t("evidence")}</span><Input value={evidence} onChange={e => setEvidence(e.target.value)} /></label>
    </div>
    <Button type="submit">{t("add")}</Button>
  </form>;
}

function OpenRow({ row, onAction }: { row: BacklogBoard["open"][number]; onAction: (payload: BacklogAction) => Promise<void> }) {
  const t = useTranslations("Superadmin.development");
  const [handoff, setHandoff] = useState(`.agents/handoffs/${row.id}.md`);
  const [closed, setClosed] = useState("");
  const [why, setWhy] = useState("");
  const [reopen, setReopen] = useState("");
  return <div className="space-y-2 border-b py-3 last:border-0">
    <div className="flex flex-wrap items-center gap-2"><Badge variant="outline">{row.priority}</Badge><strong className="min-w-0 flex-1 text-start">{row.id} — {row.task}</strong></div>
    {row.evidence && <p className="text-xs text-muted-foreground">{t("evidence")}: {row.evidence}</p>}
    <div className="flex flex-wrap items-center gap-2">
      <Button size="sm" onClick={() => void onAction({ action: "take", id: row.id, handoff })}>{t("start")}</Button>
      <select aria-label={t("priority")} value={row.priority} onChange={e => void onAction({ action: "priority", id: row.id, priority: e.target.value })} className="h-9 rounded-md border bg-background px-2 text-sm"><option>P1</option><option>P2</option><option>P3</option><option>P4</option></select>
      <details className="text-sm"><summary className="cursor-pointer rounded-md border px-3 py-2">{t("archive")}</summary><div className="mt-2 flex gap-2"><Input placeholder={t("closedNote")} value={closed} onChange={e => setClosed(e.target.value)} /><Button size="sm" onClick={() => void onAction({ action: "archive", id: row.id, closed: closed || undefined })}>{t("archive")}</Button></div></details>
      <details className="text-sm"><summary className="cursor-pointer rounded-md border px-3 py-2">{t("freeze")}</summary><div className="mt-2 grid gap-2 sm:grid-cols-2"><Input required placeholder={t("why")} value={why} onChange={e => setWhy(e.target.value)} /><Input required placeholder={t("reopen")} value={reopen} onChange={e => setReopen(e.target.value)} /><Button size="sm" disabled={!why.trim() || !reopen.trim()} onClick={() => void onAction({ action: "freeze", id: row.id, why, reopen })}>{t("freeze")}</Button></div></details>
    </div>
    <label className="block max-w-md text-xs text-muted-foreground">{t("handoff")}<Input value={handoff} onChange={e => setHandoff(e.target.value)} className="mt-1" /></label>
  </div>;
}

export function DevelopmentPanel({ board, loading, error, retry, onAction }: { board: BacklogBoard | null; loading: boolean; error: string | null; retry: () => void; onAction: (payload: BacklogAction) => Promise<void> }) {
  const t = useTranslations("Superadmin.development");
  const safeAction = async (payload: BacklogAction) => { try { await onAction(payload); toast.success(t("saved")); } catch (err) { toast.error(err instanceof Error ? err.message : t("saveFailed")); } };
  if (loading) return <div className="space-y-3"><Skeleton className="h-24" /><Skeleton className="h-40" /><Skeleton className="h-24" /></div>;
  if (error) return <StateError error={error} retry={retry} />;
  if (!board) return <div className="space-y-4"><div className="rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground"><Database className="mx-auto mb-2 h-8 w-8" />{t("empty")}</div><AddForm onAction={safeAction} /></div>;
  return <div className="space-y-4"><Card><CardHeader><CardTitle>{t("title")}</CardTitle></CardHeader><CardContent className="space-y-5">
    <section><h3 className="mb-2 font-semibold">{t("inProgress")}</h3>{board.inprogress.length ? <div className="divide-y">{board.inprogress.map(row => <div key={row.id} className="py-2"><strong>{row.id} — {row.task}</strong>{row.handoff && <a href={row.handoff} className="ms-3 inline-flex items-center gap-1 text-sm text-primary underline"><ExternalLink className="h-3 w-3" />{row.handoff}</a>}</div>)}</div> : <p className="text-sm text-muted-foreground">{t("empty")}</p>}</section>
    <section><h3 className="mb-2 font-semibold">{t("open")}</h3><AddForm onAction={safeAction} />{board.open.length ? <div className="mt-2">{board.open.map(row => <OpenRow key={row.id} row={row} onAction={safeAction} />)}</div> : <p className="py-4 text-sm text-muted-foreground">{t("empty")}</p>}</section>
    <details><summary className="cursor-pointer font-semibold">{t("frozen")}</summary><div className="mt-2 divide-y">{board.frozen.length ? board.frozen.map(row => <div key={row.id} className="py-2"><strong>{row.id} — {row.task}</strong><p className="text-sm text-muted-foreground">{row.condition}</p></div>) : <p className="py-2 text-sm text-muted-foreground">{t("empty")}</p>}</div></details>
    <details><summary className="cursor-pointer font-semibold">{t("archive")}</summary><div className="mt-2 divide-y">{board.archive.length ? board.archive.map(row => <div key={row.id} className="py-2"><strong>{row.id} — {row.task}</strong><p className="text-sm text-muted-foreground">{row.closed}</p></div>) : <p className="py-2 text-sm text-muted-foreground">{t("empty")}</p>}</div></details>
  </CardContent></Card></div>;
}
