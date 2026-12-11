# F-136 — scope

status: scoped

## Technical constraints

- `services/board` is Next.js 16 + React 19 with no Tailwind, shadcn/ui, i18n,
  lucide or sonner; the port carries local primitives, a stylesheet and a
  single-locale string catalog.
- Auth is `projectForToken` / `requireConsoleProject`; the console must never
  import product `requireSuperadmin` or a product session.
- `services/board/console-src/**` is the reference only and stays excluded from
  `tsconfig`/build.
- Browser calls carry the token as `Authorization: Bearer <token>`; the server
  page validates the token and passes it to the client shell.

## Blast radius

- `services/board/src/app/console/{page,layout}.tsx` and `console.css`.
- `services/board/src/components/console/**` (board, testing, agent-loop panels
  plus primitives/strings/api/toast).
- `services/board/src/lib/console-format.ts` (pure, tested).
- No change to `src/app/api/**`, `src/lib/board.ts`, schema or the product repo.
- Siblings from the flow map: the product `/development`, `/testing`,
  `/agent-loop` surfaces are LibraryOS-only and not present here; the
  `console-src` reference keeps compiling out of the service.

## Data-model / API impact

None. The port consumes the existing `/api/board`, `/api/items`,
`/api/items/[id]/[action]`, `/api/console/testing-health`,
`/api/console/agent-loop` and `/api/console/agent-loop/actions` contracts.
