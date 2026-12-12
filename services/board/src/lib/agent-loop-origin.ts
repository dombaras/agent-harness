/**
 * Pure, browser-safe origin helpers for Software factory board rows (F-168 / F-169).
 *
 * Shared between the server view-models (`agent-loop-factory.ts`, `agent-loop.ts`)
 * and client console components (`labels.ts`) so Intake badges and server-side
 * station items never diverge on how `[heal:…]`, `heal-…`, and `[feedback:…]`
 * markers are parsed. No `node:*` imports belong here.
 */

/** Where a piece of work came from: written by a human on the board, produced
 *  by the heal loop as a fix item, or produced by the feedback loop. Heal and
 *  feedback products become board rows (tagged in their task/evidence) and then
 *  enter the dev loop at Intake — the origin tag keeps that lineage visible. */
export type FactoryOrigin = "board" | "heal" | "feedback";

export interface OriginRowText {
  task?: string;
  evidence?: string;
}

/** Derive a board row's origin from the markers heal/feedback stamp into the
 *  task or evidence (`[heal:gate:3e3fc377]`, `[feedback:ci:…]`,
 *  `evidence: recurrence of heal-gate-3e3fc377`). Human-authored engineering
 *  rows that merely use a `[heal]` topic prefix without a colon marker or heal
 *  id stay `board`. */
export function factoryOriginOf(row: OriginRowText): { origin: FactoryOrigin; healId: string | null } {
  const text = `${row.task ?? ""} ${row.evidence ?? ""}`;
  // Heal ids appear literally (`heal-gate-3e3fc377`) or in the bracket form
  // (`[heal:gate:3e3fc377]`) — reconstruct the id from the bracket form.
  const bracket = /\[heal:([a-z]+):([0-9a-f]{6,})/i.exec(text);
  const healId =
    /heal-[a-z]+-[0-9a-f]{6,}/i.exec(text)?.[0] ??
    (bracket ? `heal-${bracket[1].toLowerCase()}-${bracket[2].toLowerCase()}` : null);
  if (/\[heal:/i.test(text) || healId) return { origin: "heal", healId };
  if (/\[feedback:/i.test(text)) return { origin: "feedback", healId: null };
  return { origin: "board", healId: null };
}

/** True when the row's text references a heal item by id or signature prefix. */
export function rowReferencesHeal(row: OriginRowText, healId: string, sig8?: string | null): boolean {
  const text = `${row.task ?? ""} ${row.evidence ?? ""}`;
  if (healId && text.includes(healId)) return true;
  if (sig8 && text.toLowerCase().includes(sig8.toLowerCase())) return true;
  return false;
}
