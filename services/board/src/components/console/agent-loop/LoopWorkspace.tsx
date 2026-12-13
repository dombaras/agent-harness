"use client";

/* Shared loop control-room shell (F-175 Slice 1).
 *
 * One calm 2-zone skeleton for the Dev factory view and the Self-heal producer
 * view: header → main content. Attention lives on the item it belongs to.
 * Secondary panels (queue, recent activity, details) live inside the main slot,
 * below the fold.
 */

import type { ReactNode } from "react";

export function LoopWorkspace({
  header,
  children,
  ariaLabel,
}: {
  header: ReactNode;
  children: ReactNode;
  ariaLabel?: string;
}) {
  return (
    <section className="c-stack c-loop-workspace" aria-label={ariaLabel}>
      {header}
      <div className="c-stack c-loop-main">{children}</div>
    </section>
  );
}
