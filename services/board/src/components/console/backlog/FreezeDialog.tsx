"use client";

import { useState } from "react";
import { Button, Dialog, Field, Input } from "@/components/console/primitives";
import { S } from "@/components/console/strings";
import type { ActionFn } from "./types";

export function FreezeDialog({
  id,
  task,
  open,
  busy = false,
  onOpenChange,
  onAction,
}: {
  id: string;
  task: string;
  open: boolean;
  busy?: boolean;
  onOpenChange: (open: boolean) => void;
  onAction: ActionFn;
}) {
  const t = S.development;
  const [why, setWhy] = useState("");
  const [reopen, setReopen] = useState("");

  const submit = async () => {
    if (!why.trim() || !reopen.trim()) return;
    if (await onAction({ action: "freeze", id, why: why.trim(), reopen: reopen.trim() })) {
      setWhy("");
      setReopen("");
      onOpenChange(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange} labelledBy="console-freeze-title">
      <div className="c-dialog-head">
        <h2 id="console-freeze-title">
          {t.freeze} <span className="c-mono c-small c-muted">{id}</span>
        </h2>
        <p>{task}</p>
      </div>
      <div className="c-stack c-stack--sm">
        <Field label={t.why}>
          <Input value={why} onChange={(e) => setWhy(e.target.value)} />
        </Field>
        <Field label={t.reopen}>
          <Input value={reopen} onChange={(e) => setReopen(e.target.value)} />
        </Field>
      </div>
      <div className="c-dialog-footer">
        <Button variant="outline" onClick={() => onOpenChange(false)}>
          {t.cancel}
        </Button>
        <Button onClick={() => void submit()} disabled={!why.trim() || !reopen.trim() || busy}>
          {t.freeze}
        </Button>
      </div>
    </Dialog>
  );
}
