"use client";

/* Origin lineage badge for board/heal/feedback work (F-168, F-173).
 *
 * When a `healId` is linked and `onInspectHeal` is provided, clicking the chip
 * jumps straight to the Heal loop workspace focused on that fix item.
 */

import { Badge, Icon } from "@/components/console/primitives";
import type { FactoryOrigin } from "@/lib/agent-loop-origin";
import { originLabel } from "./labels";

export function OriginBadge({
  origin,
  healId,
  onInspectHeal,
}: {
  origin?: FactoryOrigin | null;
  healId?: string | null;
  onInspectHeal?: (healId: string) => void;
}) {
  if (!origin || origin === "board") return null;
  const toneClass = origin === "heal" ? "c-tone-info" : "c-tone-amber";

  return (
    <>
      <Badge variant="outline" className={toneClass}>
        {originLabel(origin)}
      </Badge>
      {healId ? (
        onInspectHeal ? (
          <button
            type="button"
            className="c-heal-chip"
            title={`Inspect ${healId} in Heal loop`}
            onClick={(event) => {
              event.stopPropagation();
              onInspectHeal(healId);
            }}
          >
            <span>{healId}</span>
            <Icon name="arrow-up-right" />
          </button>
        ) : (
          <span className="c-mono c-small c-muted" title={healId}>
            {healId}
          </span>
        )
      ) : null}
    </>
  );
}
