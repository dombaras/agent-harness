"use client";

/* Shared loop control-room shell (F-175 Slice 1).
 *
 * One calm 3-zone skeleton for the Dev factory view and the later Self-heal
 * producer view: header → needs-you inbox → main content. Secondary panels
 * (queue, recent activity, details) live inside the main slot, below the fold.
 */

import type { ReactNode } from "react";

export function LoopWorkspace({
  header,
  needsYou,
  children,
  ariaLabel,
}: {
  header: ReactNode;
  needsYou: ReactNode;
  children: ReactNode;
  ariaLabel?: string;
}) {
  return (
    <section className="c-stack c-loop-workspace" aria-label={ariaLabel}>
      {header}
      {needsYou}
      <div className="c-stack c-loop-main">{children}</div>
    </section>
  );
}
