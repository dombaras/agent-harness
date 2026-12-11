"use client";

import { useState } from "react";
import { Button, Dialog, Field, Input, Select } from "@/components/console/primitives";
import { S } from "@/components/console/strings";
import type { ActionFn, BacklogBoard } from "./types";

export function AddDialog({
  epics,
  open,
  busy = false,
  onOpenChange,
  onAction,
}: {
  epics: BacklogBoard["epics"];
  open: boolean;
  busy?: boolean;
  onOpenChange: (open: boolean) => void;
  onAction: ActionFn;
}) {
  const t = S.development;
  const [task, setTask] = useState("");
  const [priority, setPriority] = useState("P3");
  const [evidence, setEvidence] = useState("");
  const [epic, setEpic] = useState("?");

  const submit = async () => {
    if (!task.trim()) return;
    if (await onAction({ action: "add", task: task.trim(), priority, evidence: evidence.trim() || undefined, epic })) {
      setTask("");
      setEvidence("");
      setEpic("?");
      setPriority("P3");
      onOpenChange(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange} labelledBy="console-add-title">
      <div className="c-dialog-head">
        <h2 id="console-add-title">{t.addItem}</h2>
        <p>{t.addItemDesc}</p>
      </div>
      <div className="c-stack c-stack--sm">
        <Field label={t.task}>
          <Input
            autoFocus
            required
            value={task}
            onChange={(e) => setTask(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                void submit();
              }
            }}
          />
        </Field>
        <div className="c-grid c-grid--3">
          <Field label={t.priority}>
            <Select value={priority} onChange={(e) => setPriority(e.target.value)}>
              {["P1", "P2", "P3", "P4"].map((p) => (
                <option key={p}>{p}</option>
              ))}
            </Select>
          </Field>
          <Field label={t.epic}>
            <Select aria-label={t.selectEpic} value={epic} onChange={(e) => setEpic(e.target.value)}>
              <option value="?">{t.unassigned}</option>
              {epics.map((item) => (
                <option key={item.key} value={item.key}>
                  {item.label}
                </option>
              ))}
            </Select>
          </Field>
          <Field label={t.evidence}>
            <Input value={evidence} onChange={(e) => setEvidence(e.target.value)} />
          </Field>
        </div>
      </div>
      <div className="c-dialog-footer">
        <Button variant="outline" onClick={() => onOpenChange(false)}>
          {t.cancel}
        </Button>
        <Button onClick={() => void submit()} disabled={!task.trim() || busy}>
          {t.add}
        </Button>
      </div>
    </Dialog>
  );
}
