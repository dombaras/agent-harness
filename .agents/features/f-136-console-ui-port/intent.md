# F-136 — intent

status: accepted

## Actor(s)

The harness operator running the shared board service on their own machine.

## Need

The operator needs one console for the project's board, testing health and agent
loop, on the same token the board API already trusts. The rich UI that was
authored in LibraryOS must live in the board service itself instead of the
product's superadmin screens.

## Outcome

Opening `/console` with a board token shows the project's development board
(queue/take/archive/freeze/priority/epic, filters, recents, row detail), the
testing-health layer cards, and the agent-loop factory/lanes/controls — all
served by `services/board`, with no product session, Prisma product schema or
i18n runtime involved.

## Acceptance criteria

- A valid token opens the board tab with the same triage affordances as the
  imported console: filters, sort, recents, add/queue/take/archive/freeze,
  priority and epic changes, and row detail with related rows.
- The testing tab renders the five-state layer cards (running vs last result,
  failures, limitation banner) from `/api/console/testing-health`.
- The agent-loop tab renders lanes, factory stations/health, timeline, queue,
  metrics, the orchestrator pause/resume control and the feedback kill switch
  from `/api/console/agent-loop[/actions]`.
- An unknown token still gets the token form/notice; a known token with no root
  gets the root notice.
- No Tailwind, shadcn, next-intl, lucide, sonner or product auth is imported by
  the console.

## Boundaries

- In scope: `services/board/src/app/console/**`,
  `services/board/src/components/console/**`, and the pure formatting helper.
- Out of scope: product Command Center/auth, Prisma schema, the `console-src`
  reference tree, and the LibraryOS forward-delete (ADR 0002 step 4).

## Open questions

- None blocking; live SSE is replaced by polling because `/api/events` only
  accepts a bearer header.
