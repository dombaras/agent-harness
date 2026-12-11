# F-321 — plan

## Value-first sequence
1. **Make work findable (highest value, smallest surface).** Extract the triage
   logic — flatten the board, search, filter, sort, related-by-epic, recent
   bookkeeping — into a framework-free `lib/backlog-view.ts`. This is the user's
   core need ("review pending items and decide what to queue"), and being pure it
   is testable without a browser.
2. **Surface it in the operator's existing screen.** Add a `BoardToolbar`
   (search + epic/priority/status filters + sort + continuation toggle +
   result count) above the existing columns, so the operator triages the board
   they already use and no new navigation is introduced.
3. **Remember context between visits.** A per-browser "recently opened" strip
   (localStorage via `useSyncExternalStore`) so returning to the dashboard resumes
   the review instead of restarting it.
4. **Deepen a single row.** A row-detail overlay with the full row and its
   same-epic siblings ("find related items"), plus the row's primary action.
5. **Preserve every existing capability.** Queue/Start/Done, CardMenu
   priority/epic/freeze/archive, add-dialog, and the SSE/60s refresh all remain;
   the change is additive and client-only.

## Product concepts applied
- **Actor-first**: designed around the superadmin's triage loop (`.agents/memory/product-principles.md`), not around the board's storage.
- **Five UI states**: ideal, empty (`empty`), loading (skeletons), error (`StateError`), and partial/no-matches (`noMatches`) are all rendered.
- **Progressive disclosure**: the board stays a three-column glance; detail opens only on demand, and Epics/Archive/Frozen stay collapsed.
- **Continuation over accumulation**: "focus: continuation" + recently-opened favor finishing in-flight work over opening new rows.
- **RTL-safe**: logical `start`/`me`/`ms` utilities only; no physical left/right.
- **No hardcoded data**: everything renders from the live board payload; recents are local UI state, never a data source.

## Reference waivers (F-135 import)

These paths are product-relative in the original LibraryOS checkout (ADR 0002 import).
They are intentionally absent in agent-harness; the live equivalents live under `services/board/`.

waived-ref: lib/backlog-view.ts reason: imported from LibraryOS by F-135 (ADR 0002); product-relative path intentionally absent in agent-harness
