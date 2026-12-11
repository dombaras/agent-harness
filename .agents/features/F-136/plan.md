# F-136 plan — Harness-owned operator console (rich UI port)

Author: planner · Feature: F-136 · Branch: `f-136-console-ui-port`
Inputs: `intent.md`, `scope.md` (authoritative), F-135 QA plan, live `services/board/src`.

## 0. Ground truth (state on `origin/main`)

The three rich panels, primitives, and `console.css` **already exist** and are
committed: `components/console/{primitives,toast,api,strings,ConsoleShell,DevelopmentPanel}.tsx`,
`backlog/*`, `testing/*`, `agent-loop/*`, `lib/{board,backlog-view,testing-health,
agent-loop,agent-loop-factory,agent-loop-process,projects,console-auth,console-format,types}.ts`,
and the shipped `/api/console/{testing-health,agent-loop,agent-loop/actions}` routes.
**But they run on bearer tokens against the *product* board API** (`GET /api/board`,
`POST /api/items[/id/action]`) via `consoleFetch(token, …)`. That is the F-136 gap:
no cookie gate, no isolated `/api/console/board|items` routes, no cookie flow, no
containment, and `page.tsx` drives auth from `?token=` (raw token lingers in URL).

What the scope's 7 phases map to: (1) primitives/CSS — **done, verify**; (2) routes —
**new**; (3)(4)(5) panels — **exist, re-wire off token**; (6) cookie flow — **new**;
(7) replace read-only shell — **finalize** (remove `?token=` as the primary flow).

Rollout order below is value-first and matches scope §5.

## Phase 1 — CSS/primitives completion (verify, tiny delta)
- Files: `components/console/primitives.tsx`, `app/console/console.css`, `app/console/layout.tsx` (all present).
- Work: audit every `c-*` class used in the three panels has a rule (grep `c-` classnames
  vs `console.css`); add missing tokens only (`c-spin`, `c-dot--warn`, `c-badge--destructive`,
  etc.). No new deps; no product primitives/i18n.
- Verify: `cd services/board && npx tsc --noEmit`.

## Phase 2 — Cookie-gated board routes + pure logic + tests (new)
- New `lib/console-http.ts` (mirrors `lib/http.ts#handleWrite`, cookie-gated, does **not**
  touch `requireProject`/`handleWrite`):
  - `consoleCommands: Record<"queue"|"take"|"archive"|"freeze"|"reopen"|"priority"|"epic", fn>`
    → maps action key to `board.ts` command (`queue/take/archive/freeze/reopen/setPriority/setEpic`).
  - `consoleActionArgs(action, body): {ok:true,args:unknown[]}|{ok:false,error:string}` — pure,
    DB-free: `queue→[]`, `take→[handoff]`, `archive→[closed]`, `freeze→[why,reopen]`
    (reject empty why+reopen), `reopen→[reason,priority]`, `priority→[priority]`, `epic→[to]`.
  - `handleConsoleWrite(request, action, run)` — `requireConsoleProject` (401/403) →
    `ensureProject(project, project)` → `run(ctx)` → `board(project)` → `{ok:true,result,board}`;
    `errorResponse` catch (400/404/409/500).
- New routes (all `export const dynamic="force-dynamic"; runtime="nodejs"`, call
  `requireConsoleProject` first — no route skips the gate):
  - `app/api/console/board/route.ts` — `GET` → `board(project)` (DB-backed; no root needed). 200 `BacklogBoard`.
  - `app/api/console/items/route.ts` — `POST` add → body `AddInput` → `board.add`. 200 `{ok,result,board}`.
  - `app/api/console/items/[id]/[action]/route.ts` — `POST` dispatcher: validate `action` allowlist,
    `consoleActionArgs`, `handleConsoleWrite`. 200 `{ok,result,board}`.
- Unit tests (new, DB-free via injection): `lib/console-http.test.ts` — dispatcher map
  covers all 7 actions + unknown action rejected; `consoleActionArgs` valid/malformed
  (missing task / empty why+reopen / bad priority); `handleConsoleWrite` 401 (no cookie),
  403 (unknown token), cross-project body ignored (token re-derives project), refreshed
  `board` returned after mutation.
- Verify: `cd services/board && npx tsc --noEmit && npx tsx --test src/lib/console-http.test.ts src/lib/console-auth.test.ts`.

## Phase 3 — Re-wire board panel off the bearer token
- Modify `components/console/api.ts`: `consoleFetch(token, path, init)` → `consoleFetch(path, init)`
  (drop token; add `credentials:"same-origin"`, keep `cache:"no-store"`). Keep `readJson`, `startVisibilityPoll`.
- Modify `components/console/ConsoleShell.tsx`: props `{token,project,root}` → `{project,root}`
  (display only). `loadBoard` → `consoleFetch("/api/console/board")`; `onAction` →
  `POST /api/console/items/<id>/<action>`; `onCreate` → `POST /api/console/items`.
  `applyBoard` already reads `{board}`; GET path reads `BacklogBoard` directly.
- Modify `components/console/backlog/types.ts`: add `"reopen"` to `BoardAction["action"]` if
  the RowDetail dialog exposes reopen. Add a `busy` guard in `DevelopmentPanel` `action`/`add`
  to prevent double-submit (mirror AgentLoopPanel's `busy`).
- Verify: `npx tsc --noEmit`.

## Phase 4 — Re-wire testing panel
- `testing/TestingHealthPanel.tsx` + `testing/LayerCard.tsx`: drop `token` prop; `consoleFetch("/api/console/testing-health")`.
- No route change (`/api/console/testing-health` already shipped). Partial/`unknown` rendering already correct — verify only.
- Verify: `npx tsc --noEmit`.

## Phase 5 — Re-wire agent-loop panel
- `agent-loop/AgentLoopPanel.tsx`: drop `token` prop; read `/api/console/agent-loop`, actions via
  `POST /api/console/agent-loop/actions` (already shipped; keep allowlist). Confirm `busy`
  double-submit guard + `requiresConfirm` `window.confirm` intact.
- Verify: `npx tsc --noEmit`.

## Phase 6 — Token-entry cookie flow + redirect + containment
- New `app/console/actions.ts` (`"use server"`): `setToken(formData)` → read `token` →
  `projectForToken(token)`; unknown → `redirect("/console?error=unknown-token")`; valid →
  `cookies().set("board_token", token, { httpOnly:true, sameSite:"strict", path:"/", secure:<https?>)` →
  `redirect("/console")` (token-less URL). (Alt if server-action cookie+redirect proves awkward:
  `app/api/console/token/route.ts` POST → set cookie → `NextResponse.redirect(...,303)`.)
- Modify `app/console/page.tsx`: read `board_token` cookie via `cookies()` (no more `?token=`
  as authority); absent → `TokenForm` (now `POST` to the action, `type="password"`);
  `?error=unknown-token` → unknown-token Notice; present → `projectForToken` → `projectRoot` →
  render `<ConsoleShell project root>` (no token). Keep `force-dynamic`.
- Containment note: client never sends project/root/token as authority — every `/api/console/*`
  re-derives project from the cookie. `board_token` `Path=/` reaches both `/console` and `/api/console/*`.
- Verify: `npx tsc --noEmit`; manual: set token → redirect → token-less URL; clear cookie → form.

## Phase 7 — Replace read-only shell / finalize
- The `?token=` GET form is gone from the primary flow (query support stays in `console-auth`
  for API clients/tests). Confirm `/console` is the single cookie-gated surface and no panel
  imports `requireProject`/bearer. Keep `console-src/**` excluded (tsconfig) and untouched.

## Route contract summary
| Route | Method | Req | Success | Errors |
|---|---|---|---|---|
| `/api/console/board` | GET | cookie/bearer/header | 200 `BacklogBoard` | 401,403,404(unknown project),500 |
| `/api/console/items` | POST | `AddInput` | 200 `{ok,result,board}` | 400,401,403,404,409,500 |
| `/api/console/items/[id]/[action]` | POST | per-action body | 200 `{ok,result,board}` | 400(unknown action/malformed),401,403,404,409,500 |
| `/api/console/testing-health` | GET | (shipped) | 200 `TestingHealthResponse` | 400(no root),401,403,500 |
| `/api/console/agent-loop[/actions]` | GET/POST | (shipped) | 200 | 400,401,403,500 |

All mutations return the refreshed `BacklogBoard`; the panel re-renders in place (no `router.refresh()`).

## Edge / failure paths
- Missing token (no cookie/bearer/header/query) → 401; unknown token → 403 (all routes).
- Cookie absent on `/console` → render token form; `?error=unknown-token` → unknown-token notice.
- Cross-project attempt (client supplies project/`x-project` differing from token) → ignored; route uses token's project (test).
- Missing project root: board routes are DB-backed and **root-independent**; only the shipped
  fs-backed routes (`testing-health`/`agent-loop`/`actions`) return 400 on no root.
- Board API unavailable (Prisma/DB) → `errorResponse` 500 `{error}`; panel shows error + retry.
- Malformed action → 400; malformed JSON body → 400.
- Stale/partial testing/agent-loop → readers return `unknown`/`partial`, panels render as such (never fabricated pass) — already implemented.
- Double-submit: board commands are idempotent ("already queued/archived/in-progress"); add is
  guarded by advisory lock + duplicate-ID; add a client `busy` disable in the board panel.

## Verification matrix (cheap → heavy)
1. `cd services/board && npx tsc --noEmit` — cheap (<30s); run after every phase.
2. `cd services/board && npx tsx --test src/lib/console-http.test.ts src/lib/console-auth.test.ts src/lib/backlog-view.test.ts src/lib/console-format.test.ts` — cheap, DB-free.
3. `cd services/board && npm test` — scoped; `board.test.ts` needs a live `.env.test` Postgres; run once before finalize.
4. `cd services/board && npm run build` — verifies `console-src` excluded + no `node:fs` leaks into client bundles (feasible).
5. Harness gates (repo root): `npm run test:quick` (regression <3min) → `npm run test:qa-plan -- --base=origin/main`, `npm run test:wiring`, `npm run test:docs` (mechanical).

## Risks & rollback
- Bearer board API (`/api/board`, `/api/items/*`, `handleWrite`) and Prisma schema stay **untouched**; console routes are additive under `/api/console/*`. Rollback = drop the new routes + revert the panel re-wire; the existing bearer shell still works.
- Keep the current bearer `ConsoleShell` as fallback until Phase 3–5 panels pass typecheck (re-wire panels last, one at a time).
- Cookie must set `path:"/"` explicitly or panel fetches silently lose the token.
- `ensureProject` on first write vs read: board GET must not 500 when the token's project row is absent — return 404 via `errorResponse` (NotFoundError) or an empty board; decide in Phase 2.
