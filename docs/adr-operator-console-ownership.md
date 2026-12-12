# ADR 0002 — The development console belongs to the harness, not the product app

- **Status:** Accepted
- **Date:** 2026-12-11
- **Owner:** harness
- **Supersedes:** ADR 0001 §4/§10 where the dashboard UI is described as the
  project's `F-321` and kept in the product app. The board **service** decision
  in ADR 0001 stands.

## 1. Context

ADR 0001 moved the canonical board out of the code repo into a standalone
service (`services/board`), but deliberately left the operator dashboard in the
host product (LibraryOS) and proxied the board through
`app/api/admin/backlog`. The same pattern then repeated for the harness-owned
Testing health (F-295) and Agent loop (F-399) surfaces: the product app grew
routes, readers, and controls that read the developer machine's `.agents/` and
`.serve/` artifacts and drive the harness orchestrator.

That is a real ownership mixup:

- The product app now ships code whose actor is the **harness operator**, not a
  library member or a product superadmin.
- Product releases (Next.js app, Prisma schema, auth, i18n, mobile) are coupled
  to harness tooling changes, and harness tooling changes are authored in the
  product repo.
- The orchestrator/agent-loop source already lives in this repo
  (`templates/scripts/orchestrator*.js`, `factory-view.js`); the product copies
  are deployed artifacts. The web console was the exception, authored in the
  product. Its feature docs and history sit in the wrong repo.

The product superadmin itself (Command Center, Users & Communities, account
deletion review, reports, settings, friction/telemetry) is genuinely
product-specific and must stay in LibraryOS.

## 2. Decision

**The harness owns the entire operator development console:**

- The Development board (queue/take/archive/freeze/priority/epics), Testing
  health, and Agent loop (orchestrator/heal/feedback/nightly status and bounded
  controls).
- The console is a **standalone local surface**, served by the board service
  (`services/board`) or an adjacent harness service. It is not embedded in any
  product app and is not copied into projects by `init`/`update`.
- The console reads the selected project's `.agents/`, `.serve/`, and board
  artifacts through a local project-root registry; it never assumes a product
  database or product auth.
- Console access is local-only (bind `127.0.0.1`) behind a harness token gate.
  It does not reuse `requireSuperadmin`.

**LibraryOS keeps the product superadmin only:**

- Command Center `/`, Users & Communities `/users-communities`, and the product
  `/api/admin/*` routes that back them.
- No `/development`, `/testing`, or `/agent-loop` routes, readers, or controls.
  The sidebar links out to the harness console URL when configured.

**History follows the code:**

- Commits that authored the moved console paths in LibraryOS are extracted with
  a path-filtered history rewrite and imported into this repo (merge with
  unrelated histories), so `git log`/`--follow` on the console source shows the
  original work.
- The LibraryOS removal is a normal forward commit. Purging those paths from
  LibraryOS history would rewrite every downstream SHA and requires an explicit
  force-push decision; it is not part of this ADR.

## 3. Ownership matrix

| Surface | Owner | Location |
|---|---|---|
| Board API + DB + SSE | harness | `services/board/` |
| Development board UI | harness | console app in `services/board/` |
| Testing-health reader + UI | harness | console app in `services/board/` |
| Agent-loop reader + UI + controls | harness | console app in `services/board/` |
| Orchestrator, worker, store, factory view | harness | `templates/scripts/`, `tests/` |
| Personas, rules, skills, QA gates | harness | `templates/` |
| Command Center, Users & Communities, product reports/settings | LibraryOS | `app/[locale]/`, `components/superadmin/`, product APIs |
| Member/mobile/catalog/lending | LibraryOS | product repo |

## 4. Consequences

- The operator opens one harness console for board + loop health; the product
  app loses a developer-only dependency and can be reviewed as a product.
- The console needs a project-root association (board `Project` row or a local
  `~/.config/agent-harness/projects.json`) and a local token gate.
- The board service becomes the single place to evolve development tooling;
  harness releases can change it without touching LibraryOS.
- Existing LibraryOS bookmarks to `/development`, `/testing`, `/agent-loop`
  redirect to the console URL (or 404 with a pointer) after the move.

## 5. Migration steps

1. Extract the moved paths from LibraryOS into an imported history branch
   (`app/[locale]/{development,testing,agent-loop}`, the three admin API
   directories, the console components/readers, the feature docs, and their
   tests). **Done — `import/pvl-dev-console`.**
2. Import into `agent-harness` under `services/board/console-src/` (code) and
   `.agents/features/` (docs), preserving the merge parent. **Done (F-135).**
3. Port the console into `services/board` with a local token gate and project
   root resolution; keep the pure readers (`agent-loop-factory`, testing-health,
   backlog-view) and their tests. **Done (F-136):** the rich panels, cookie-gated
   board APIs, and the token-entry cookie flow are implemented; the token-entry
   round trip remains a manual browser check in the QA plan.
4. Delete the moved paths from LibraryOS in a forward commit, remove the
   sidebar entries, and point at the console URL. **Done (F-400):** LibraryOS
   `e4fc479` removed the three pages, their admin APIs, readers, panels, and
   tests; the sidebar links out to the console when
   `NEXT_PUBLIC_HARNESS_CONSOLE_URL` is configured, and the removed paths
   return 404.
   **Follow-up (seamless handoff):** the sidebar link now goes through
   LibraryOS `app/api/admin/harness-console/route.ts`, which enforces
   `SUPER_ADMIN`, attaches `HARNESS_CONSOLE_TOKEN` server-side, and redirects to
   `<console>/console/handoff?token=…&view=loop`. The console exchanges the
   token for its HttpOnly cookie and lands on the agentic loop; the secret
   never sits in page markup or the final URL, and the operator never searches
   for or pastes a token. `board-service.sh link <project-dir>` writes
   `HARNESS_CONSOLE_URL`, `HARNESS_CONSOLE_TOKEN`, and the `BACKLOG_*` pair into
   the project's `.env.local` (idempotent managed block), and `install` runs
   `link-all` over `~/.config/agent-harness/projects.json` so every
   harness-managed repo is wired automatically.
5. Verify: harness `test:quick`/`test:board` + console tests; LibraryOS
   `test:quick` + route inventory. **Done:** harness F-135/F-136; LibraryOS
   F-400 pre-push 21/21 green and CI green (`48778160825`).
