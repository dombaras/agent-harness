"use client";

/* Operator control with an inline two-step confirmation (F-138).
 *
 * Native `window.confirm` is banned, so a destructive control first swaps
 * itself for an inline "Confirm? / Confirm / Cancel" group. A control the
 * snapshot marks unavailable renders its provided reason instead of a dead
 * disabled button.
 */

import { useState } from "react";
import { Button, Icon } from "@/components/console/primitives";
import { S } from "@/components/console/strings";
import type { ControlState } from "@/lib/agent-loop";
import { controlIcon, controlLabel } from "./labels";

export function ControlButton({
  control,
  busy,
  variant = "outline",
  onRun,
}: {
  control: ControlState;
  busy: boolean;
  variant?: "default" | "outline" | "destructive";
  onRun: (control: ControlState) => void;
}) {
  const t = S.agentLoop;
  const [confirming, setConfirming] = useState(false);

  if (!control.available) {
    return control.reason ? (
      <p className="c-small c-muted" style={{ margin: 0, maxWidth: 320 }}>
        {t.controlsUnavailable.replace("{reason}", control.reason)}
      </p>
    ) : null;
  }

  if (confirming) {
    return (
      <div className="c-row" style={{ gap: 6 }} role="group" aria-label={t.confirmQuestion}>
        <span className="c-small" style={{ fontWeight: 500 }}>
          {t.confirmQuestion}
        </span>
        <Button
          size="sm"
          variant="destructive"
          disabled={busy}
          onClick={() => {
            setConfirming(false);
            onRun(control);
          }}
        >
          {t.confirmYes}
        </Button>
        <Button size="sm" variant="ghost" onClick={() => setConfirming(false)}>
          {t.confirmNo}
        </Button>
      </div>
    );
  }

  return (
    <Button
      variant={variant}
      size="sm"
      disabled={busy}
      onClick={() => {
        if (control.requiresConfirm) setConfirming(true);
        else onRun(control);
      }}
    >
      <Icon name={controlIcon(control.key)} />
      {busy ? t.working : controlLabel(control.key)}
    </Button>
  );
}
