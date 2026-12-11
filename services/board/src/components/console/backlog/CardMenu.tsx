"use client";

import { useEffect, useRef, useState } from "react";
import { Button, Icon } from "@/components/console/primitives";
import { S } from "@/components/console/strings";
import type { ActionFn, BacklogBoard } from "./types";

/* Overflow menu for one board row: priority, epic, freeze and archive.
 * A local popover keeps the console dependency-free (no Radix dropdown). */
export function CardMenu({
  id,
  priority,
  epic,
  epics,
  withPriority,
  withEpic,
  withFreeze,
  withArchive,
  onAction,
  onFreeze,
  onArchive,
}: {
  id: string;
  priority: string;
  epic: string;
  epics: BacklogBoard["epics"];
  withPriority: boolean;
  withEpic: boolean;
  withFreeze: boolean;
  withArchive: boolean;
  onAction: ActionFn;
  onFreeze: () => void;
  onArchive: () => void;
}) {
  const t = S.development;
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointer = (event: MouseEvent) => {
      if (!ref.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const choose = (payload: Parameters<ActionFn>[0]) => {
    setOpen(false);
    void onAction(payload);
  };

  return (
    <div className="c-menu" ref={ref}>
      <Button
        variant="ghost"
        size="icon"
        aria-haspopup="menu"
        aria-expanded={open}
        title={t.more}
        onClick={() => setOpen((value) => !value)}
      >
        <Icon name="more" />
        <span className="c-sr-only">{t.more}</span>
      </Button>
      {open ? (
        <div className="c-menu-pop" role="menu">
          {withPriority ? (
            <>
              <p className="c-menu-group-label">{t.setPriority}</p>
              {["P1", "P2", "P3", "P4"].map((p) => (
                <button
                  key={p}
                  type="button"
                  role="menuitemradio"
                  aria-checked={priority === p}
                  className="c-menu-item c-menu-radio"
                  onClick={() => choose({ action: "priority", id, priority: p })}
                >
                  {p}
                </button>
              ))}
            </>
          ) : null}
          {withEpic ? (
            <>
              {withPriority ? <div className="c-menu-sep" /> : null}
              <p className="c-menu-group-label">{t.assignEpic}</p>
              <button
                type="button"
                role="menuitemradio"
                aria-checked={!epic || epic === "?"}
                className="c-menu-item c-menu-radio"
                onClick={() => choose({ action: "epic", id, to: "?" })}
              >
                {t.unassigned}
              </button>
              {epics.map((item) => (
                <button
                  key={item.key}
                  type="button"
                  role="menuitemradio"
                  aria-checked={epic === item.key}
                  className="c-menu-item c-menu-radio"
                  onClick={() => choose({ action: "epic", id, to: item.key })}
                >
                  {item.label}
                </button>
              ))}
            </>
          ) : null}
          {(withPriority || withEpic) && (withFreeze || withArchive) ? <div className="c-menu-sep" /> : null}
          {withFreeze ? (
            <button
              type="button"
              role="menuitem"
              className="c-menu-item"
              onClick={() => {
                setOpen(false);
                onFreeze();
              }}
            >
              <Icon name="snowflake" />
              {t.freeze}
            </button>
          ) : null}
          {withArchive ? (
            <button
              type="button"
              role="menuitem"
              className="c-menu-item"
              onClick={() => {
                setOpen(false);
                onArchive();
              }}
            >
              <Icon name="check" />
              {t.archive}
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
