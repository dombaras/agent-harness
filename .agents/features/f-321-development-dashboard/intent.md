# F-321 — Development dashboard triage redesign

epic: devops · status: shipped

consume: `GET /api/admin/backlog` board payload (`BacklogBoard`) · `lib/backlog-view.ts`
consumed-by: `components/superadmin/DevelopmentPanel.tsx` (superadmin web)

## Actor(s)/Who
The platform operator (superadmin) who reviews the canonical `BACKLOG.md` board
each session to decide what to queue for work. Today the board is a flat
Open/Queued/In-progress column view, so a growing backlog of dozens of rows
cannot be scanned quickly.

## Need/Why
Choosing the next piece of work requires finding relevant rows among many. The
current panel offers no search, no filtering, no ranking, no memory of what was
just looked at, and no way to see how a row relates to the rest of its area. The
operator reads raw rows and scrolls.

## Outcome
The Development dashboard becomes a triage surface: the operator searches by
id/task/evidence/epic, filters by epic, priority, and status, sorts by priority
/id/epic/recently-opened, toggles "focus: continuation" to isolate In-progress +
Queued work, sees a "recently opened" strip on return, and opens a row for a
detail view that lists same-epic related items and the row's actions.

## Acceptance criteria
- [x] A search box matches id, task, evidence, and epic (label or key), multi-term ANDed.
- [x] Epic, priority, and status filters combine (intersection) with free-text search.
- [x] "Focus: continuation" narrows the board to In-progress + Queued rows.
- [x] Sort offers priority (default), id, epic, and recently-opened, all deterministic.
- [x] Opening a row records it in a per-browser "recently opened" strip (deduped, capped).
- [x] The row detail shows the full task/evidence/handoff and clickable same-epic related items.
- [x] Empty filter results show an explicit no-matches state; five UI states preserved.
- [x] Client-side only — no API, schema, auth, or data-model change; RTL-safe logical props.

## Reference waivers (F-135 import)

These paths are product-relative in the original LibraryOS checkout (ADR 0002 import).
They are intentionally absent in agent-harness; the live equivalents live under `services/board/`.

waived-ref: lib/backlog-view.ts reason: imported from LibraryOS by F-135 (ADR 0002); product-relative path intentionally absent in agent-harness
waived-ref: components/superadmin/DevelopmentPanel.tsx reason: imported from LibraryOS by F-135 (ADR 0002); product-relative path intentionally absent in agent-harness
