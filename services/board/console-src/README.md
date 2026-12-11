# Imported development-console source

This directory holds the operator console source that was authored in LibraryOS
(`publicvirtuallibrary`) and imported here by F-135 / ADR 0002. The import used a
path-filtered history rewrite merged with `--allow-unrelated-histories`, so
`git log --follow` on any file below still shows the original work.

Layout of the import:

- `app/` — the three console routes (`development`, `testing`, `agent-loop`) and
  the `/api/admin/*` handlers they called.
- `components/` — the console panels and dialogs.
- `lib/board-service.ts` — the product-side HTTP proxy to the board service.
  The console does **not** need it: the console is served by `services/board`
  and reads the board directly.
- `tests/` — the two component/proxy tests that depend on product-only code.

Two pieces have already moved into the live service and are no longer here:

- the pure readers `backlog-view`, `testing-health`, `agent-loop`,
  `agent-loop-factory`, and `agent-loop-process` live in `services/board/src/lib/`;
- their tests live next to them and run under `services/board`'s `npm test`.

What is deliberately **not** imported: `components/app-sidebar.tsx`,
`components/superadmin/{AuthScreens,StateError}.tsx`, `components/ui/**`,
`messages/{en,he}.json`, `lib/page-messages.ts`, and `package.json`. The console
must supply its own shell, token gate, layout and strings — it must never reuse
product auth (`requireSuperadmin`).

## Remaining work (follow-up row on the board)

The service now serves a token-gated, project-scoped console shell at
`/console` plus the reader APIs under `/api/console/*`. Porting the rich React
panels (board queue/take/archive/freeze dialogs, testing layer cards, agent-loop
controls) from this directory into `services/board/src/app` is the follow-up
row. Until then this directory is the porting reference and is excluded from the
service's `tsconfig`/build.
