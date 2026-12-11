"use client";

import { useState } from "react";
import { Button, Dialog, Field, Input } from "@/components/console/primitives";
import { S } from "@/components/console/strings";
import type { ActionFn } from "./types";

export function ArchiveDialog({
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
  const [closed, setClosed] = useState("");

  const submit = async () => {
    if (await onAction({ action: "archive", id, closed: closed.trim() || undefined })) {
      setClosed("");
      onOpenChange(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange} labelledBy="console-archive-title">
      <div className="c-dialog-head">
        <h2 id="console-archive-title">
          {t.archive} <span className="c-mono c-small c-muted">{id}</span>
        </h2>
        <p>{task}</p>
      </div>
      <Field label={t.closedNote}>
        <Input
          placeholder={t.closedNote}
          value={closed}
          onChange={(e) => setClosed(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              void submit();
            }
          }}
        />
      </Field>
      <div className="c-dialog-footer">
        <Button variant="outline" onClick={() => onOpenChange(false)}>
          {t.cancel}
        </Button>
        <Button onClick={() => void submit()} disabled={busy}>
          {t.archive}
        </Button>
      </div>
    </Dialog>
  );
}
