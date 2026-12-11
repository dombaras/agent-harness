"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import type { ActionFn } from "./types";

export function FreezeDialog({ id, task, open, onOpenChange, onAction }: { id: string; task: string; open: boolean; onOpenChange: (o: boolean) => void; onAction: ActionFn }) {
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
