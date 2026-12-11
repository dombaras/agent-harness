# Superadmin "Development" tab — value-led implementation plan

status: planned
owned-by: planner (plan layer)
consumed-by: frontend-engineer (tab + API routes) · qa-architect (progression test)
consumes: `.agents/features/superadmin-backlog/intent.md` · `scripts/backlog.js`
          (extended in parallel with `list --json` + `priority <id> --p P1..P4`)

## Outcome framing
The Super Admin (owner/operator) needs to view, prioritize, allocate, and archive the
canonical development board from the dashboard — one source of truth shared with agent
tooling — with no CLI or file editing. This plan sequences that outcome value-first:
see the board, then mutate it, then seed it, then harden it.

## Value-first sequence

**Step 1 — Structured read of the canonical board (`list --json`).**
Deliver a machine-readable snapshot of all four sections (Open priority-sorted, In
progress with handoff, Frozen, Archive) through the shared `scripts/backlog.js` contract
(`list --json`). Value: the operator's core outcome starts with "see the real board"; the
read must come from the one canonical source so the dashboard and agent tooling can never
diverge. Owned by system-architect (parallel, in flight), consumed by every later step.
Not prunable — it is the foundation.

**Step 2 — "Development" tab rendering all four sections.**
Add a `Development` tab to `app/[locale]/page.tsx` (shadcn `Tabs`) and a
`components/superadmin/DevelopmentPanel.tsx` rendering Open (P1→P4) · In progress
(handoff link) · Frozen · Archive from the Step 1 payload, following the `FrictionPanel`
props pattern (loading/error/empty handled via props). Value: this is the smallest slice
that ships the core outcome "the operator can SEE the board in-tab" — pure read, highest
value, immediately demonstrable. Ships first; not prunable.

**Step 3 — Priority + take/archive/freeze mutations.**
Auth-gated write routes (`requireSuperadmin`) mapping the exact board ladder: set priority
(P1–P4, Open-only) → `priority <id> --p`; allocate to a session → `take <id> --handoff`;
ship → `archive <id> --closed`; park → `freeze <id> --why --reopen`. Every mutation
persists through `scripts/backlog.js` and re-reads the board after success. Value: seeing
is necessary but the outcome is "mutate the board in-tab"; this removes the CLI/agent
dependency — the heart of the operator's frustration. Not prunable — the other half of
the core outcome.

**Step 4 — Add-item form.**
An "Add first item" CTA (doubling as the empty-state way forward) opening a small form
that calls `add <task> [--p] [--evidence]` and appends to Open in priority order. Value:
without it the operator can move existing work but never seed new work — a dead-end on a
fresh board. Lower priority than view/mutate existing rows. Not prunable — closes the
"empty = default" dead-end.

**Step 5 — The 5 UI states.**
Skeleton loading rows; an empty state with the add CTA; a user-visible error banner naming
the failed read/write with a retry that re-runs `list`/the mutation (no silent
`console.warn`); and partial rendering that keeps single/few rows undistorted. Value: the
operator is frustrated by blind spots and dead-ends; a silent mutation failure re-creates
the exact blind spot this feature removes. Not prunable — a product law, not a feature.

**Step 6 — QA progression test.**
A progression test asserting the read path returns the canonical board and each mutation
(priority/take/archive/freeze/add) persists via `scripts/backlog.js` and keeps
`npm run test:backlog` green. Value: proves the "board and dashboard never diverge"
acceptance criterion, not merely that the UI renders. Not prunable — the verification of
the outcome.

## Product concepts applied

- **Single-pane operational health for the owner** — Step 2 joins Development to
  Friction/Satisfaction/Settings as one more pane, and Step 3 turns it into a control
  surface, closing the blind spot where the canonical work list lived outside the dashboard.
- **Value-led sequencing** — Steps 1→2 ship "see the board" (smallest slice) before Step 3
  adds mutation; Steps 4–6 land only after the see-and-mutate outcome is real.
- **Progressive disclosure** — Step 2 folds Frozen/Archive behind sections so the Open
  board stays the focus; Step 3 makes high-frequency actions (take, priority, archive) one
  tap, with add behind a CTA (Step 4).
- **The 5 UI states / Empty = default / No dead-ends** — Step 5 realizes ideal/empty/
  loading/error/partial explicitly, treats the empty board as a primary design target, and
  guarantees every state has a way forward (retry, add CTA).
- **Mobile-first end-user (by exclusion)** — no member/mobile surface is touched; this is a
  web operator surface only, honoring "the web is never a second end-user UI".

## Shared contract (single owner, consumed by the tab)

- `scripts/backlog.js` — **owns** the read/write contract: `list --json` (structured board
  snapshot) and `priority <id> --p P1..P4` (Open-only re-sort), alongside the existing
  `add`/`take`/`archive`/`freeze` commands.
- `app/api/admin/backlog/...` routes (auth-gated via `requireSuperadmin`) — **consume** that
  contract: they shell out to / require `scripts/backlog.js` and never parse `BACKLOG.md`
  directly (one source of truth).
- `components/superadmin/DevelopmentPanel.tsx` + `messages/{en,he}.json` `Superadmin.*`
  strings — **consume** the API payloads; the tab models the ladder exactly (no finer statuses).

## Out of scope

No schema/DB changes · no mobile surface · no fine-grained statuses beyond the four-section
ladder · no git auto-commit (persist to file only).

## Reference waivers (F-135 import)

These paths are product-relative in the original LibraryOS checkout (ADR 0002 import).
They are intentionally absent in agent-harness; the live equivalents live under `services/board/`.

waived-ref: app/[locale]/page.tsx reason: imported from LibraryOS by F-135 (ADR 0002); product-relative path intentionally absent in agent-harness
waived-ref: components/superadmin/DevelopmentPanel.tsx reason: imported from LibraryOS by F-135 (ADR 0002); product-relative path intentionally absent in agent-harness
waived-ref: app/api/admin/backlog/ reason: imported from LibraryOS by F-135 (ADR 0002); product-relative path intentionally absent in agent-harness
