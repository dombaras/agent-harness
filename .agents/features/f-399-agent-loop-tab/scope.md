# F-399 — scope

status: scoped

## Technical constraints

- Mirror the F-295 testing-health pattern: a server-only reader in
  `lib/agent-loop.ts` that never throws and degrades a missing or malformed
  artifact to `unknown` with an explicit source status.
- No database schema or migration. The tab aggregates existing local harness
  artifacts; interventions write only existing harness state files.
- Superadmin-only: `GET /api/admin/agent-loop` and
  `POST /api/admin/agent-loop/actions` are guarded by `requireSuperadmin`.
  Interventions additionally require a local development checkout
  (`NODE_ENV === "development"`, no `VERCEL`, `.agents/` present).
- No arbitrary command execution or free-text process spawn. Each control maps
  to one fixed write on an existing artifact (orchestrator `paused`, feedback
  `kill_switch`).
- RTL: logical CSS utilities (`ms-*`/`me-*`, `text-start`) so Hebrew stays
  readable.
- Stack versions: Next App Router, next-intl, Radix/`shadcn` primitives already
  in the repo, no new dependency.

## Blast radius

New surfaces:

- `lib/agent-loop.ts` — reader + response contract.
- `app/api/admin/agent-loop/route.ts` — snapshot endpoint.
- `app/api/admin/agent-loop/actions/route.ts` — allowlisted interventions.
- `app/[locale]/agent-loop/page.tsx` + `app/[locale]/agent-loop/agent-loop-view.tsx` — page shell.
- `components/superadmin/agent-loop/AgentLoopPanel.tsx` — client panel.
- `scripts/qa/tests/f-399-agent-loop.test.ts` — hermetic reader tests.

Changed surfaces:

- `components/app-sidebar.tsx` — top-level superadmin nav entry.
- `lib/page-messages.ts` — page-scoped catalog for the new tab.
- `messages/en.json` / `messages/he.json` — `Sidebar.agentLoop` and
  `Superadmin.agentLoop`.

Cross-surface siblings: the operational tab is web-superadmin only; there is no
mobile twin. `.agents/memory/flow-map.md` registers no flow for this tab, and
the shell nav change does not alter any registered flow's behavior.

## Data-model / API impact

- Schema/migration: none.
- `GET /api/admin/agent-loop` → `AgentLoopResponse` (verdict, five lanes,
  newest-first timeline, queue, metrics, controls, source status), superadmin
  only; deployed environments get HTTP 200 with an explicit limitation.
- `POST /api/admin/agent-loop/actions` → accepts one of
  `{ orchestrator-pause | orchestrator-resume | feedback-kill | feedback-unkill }`,
  superadmin + local development only; returns the observed state or 400/403.
