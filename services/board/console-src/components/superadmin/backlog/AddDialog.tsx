"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import type { ActionFn, BacklogBoard } from "./types";

export function AddDialog({ epics, open, onOpenChange, onAction }: { epics: BacklogBoard["epics"]; open: boolean; onOpenChange: (o: boolean) => void; onAction: ActionFn }) {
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
