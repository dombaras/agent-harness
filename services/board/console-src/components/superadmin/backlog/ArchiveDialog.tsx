"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import type { ActionFn } from "./types";

export function ArchiveDialog({ id, task, open, onOpenChange, onAction }: { id: string; task: string; open: boolean; onOpenChange: (o: boolean) => void; onAction: ActionFn }) {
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
