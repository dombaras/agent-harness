/**
 * Pure console URL state (F-175 Slice 2).
 *
 * `?view=` selects the console tab and `?item=` restores the open work item so
 * a refresh or a shared link lands on the exact same drawer. Board and Testing
 * never own an item; the Dev and Self-heal views do. Kept free of React/DOM so
 * the rules are table-testable and the server page and client shell agree.
 */

export const CONSOLE_VIEWS = ["board", "dev", "heal", "testing"] as const;
export type ConsoleView = (typeof CONSOLE_VIEWS)[number];

/** Legacy/alias view names kept working (`?view=loop` was the old Dev label). */
const VIEW_ALIASES: Record<string, ConsoleView> = { loop: "dev" };

const MAX_ITEM_LENGTH = 80;

export function parseConsoleView(value: string | null | undefined): ConsoleView | undefined {
  if (!value) return undefined;
  const normalized = value.trim().toLowerCase();
  if (!normalized) return undefined;
  const aliased = VIEW_ALIASES[normalized] ?? normalized;
  return (CONSOLE_VIEWS as readonly string[]).includes(aliased)
    ? (aliased as ConsoleView)
    : undefined;
}

/** Work-item ids are short (`F-173`, `heal-gate-3e3fc377`); trim, cap, and treat blank as absent. */
export function normalizeConsoleItem(value: string | null | undefined): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  return trimmed.slice(0, MAX_ITEM_LENGTH);
}

/** Only the two loop views can hold an open work item. */
export function itemSupportsView(view: ConsoleView): view is "dev" | "heal" {
  return view === "dev" || view === "heal";
}

/** Query string for `history.replaceState`; always carries the view, never a token. */
export function buildConsoleQuery(view: ConsoleView, item: string | null = null): string {
  const params = new URLSearchParams();
  params.set("view", view);
  const normalized = normalizeConsoleItem(item);
  if (normalized && itemSupportsView(view)) params.set("item", normalized);
  return params.toString();
}
