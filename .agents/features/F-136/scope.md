# F-136 scope — Harness-owned operator console (rich UI port)

Author: system-architect · Feature: F-136 · Branch: `f-136-console-ui-port`
Inputs: `intent.md` (accepted), ADR 0002, F-135 handoff/QA plan, live `services/board/src`, imported `console-src/`.

## 1. Rendering & data-flow shape

- **Server components**: only the `/console` shell — token gate, `projectForToken`
  → `projectRoot` resolution, and a first-paint snapshot (`board()`,
  `readTestingHealth(root)`, `readAgentLoop(root)`). Everything interactive is client.
- **Client components**: the three panels (board triage, testing layers, agent
  loop) plus dialogs and toasts. They own their state (filters, selected row,
  poll, confirm) and never touch `node:fs`; they import reader *types only*.
- **Identity flow**: the server page resolves `project` and `root` from the token
  and passes them to the client as display values only. The client **never** sends
  a project name, root, or token as authority — every `/api/console/*` route
  re-derives the project from the token. This is the cross-project containment
  invariant (see §4).
- **Token transport**: `console-auth` already accepts four — `Authorization:
  Bearer`, `x-console-token` header, `?token=` query, `board_token` cookie. The
  browser console uses the **cookie as the transport of record** (HttpOnly); the
  query param exists only for the token-entry form, which sets the cookie and
  then redirects to a token-less `/console` so the raw token never lingers in the
  URL/history. Header/bearer transports remain for API clients and tests.
- **Refresh**: after each mutation the write route returns the refreshed
  `BacklogBoard` (mirroring `handleWrite`); the panel refetches `GET
  /api/console/board` and re-renders in place. No full-page `router.refresh()`
  (it would reset client filter/dialog state). SSE is deferred (see §5).

## 2. UI foundation

- The service has **no Tailwind/shadcn/i18n** and must not import product
  primitives or strings (F-135 contract). Choose the smallest durable approach:
  **small local primitives + one global CSS file**, no new dependencies.
- Ported: the *logic* of the imported panels (`flattenBoard`/`triageRows`
  already live in `lib/backlog-view.ts`; the readers already live in `lib/`).
  Rewritten: the JSX, which is coupled to `lucide-react`, `next-intl`, `sonner`,
  and `components/ui/**`. Replace them with ~6 local primitives
  (`Button`, `Card`, `Badge`, `Skeleton`, a native-`<dialog>` modal, a local
  toast), inline SVG/text glyphs for icons, and hardcoded **English** literals
  (operator-only surface; no i18n, no RTL requirement).
- `console-src/` stays reference-only and **excluded from tsconfig/build** (already
  excluded). `console-src/lib/board-service.ts` and its two product tests are
  **not** ported — the console reads the board directly, never through a product
  proxy.

## 3. Action mapping (intent action → service API)

Reuse the existing `board.ts` commands and reader APIs; add only console-scoped
route handlers that change the auth transport (cookie) while delegating to the
same commands. Do not invent product APIs.

**Decision (orchestrator):** keep the new `/api/console/*` board routes isolated
over a cookie-gated `lib/console-http.ts` wrapper; do **not** generalize
`requireProject`/`handleWrite` to accept console cookies. The board API's
existing bearer contract and its tests stay untouched, and the console gate
remains a single auditable surface.

| Operator action | Endpoint | Backing code |
|---|---|---|
| Queue row | `POST /api/console/items/[id]/queue` (new) | `board.queue()` |
| Take/start row | `POST …/take` (new) | `board.take()` |
| Archive/done | `POST …/archive` (new) | `board.archive()` |
| Freeze row | `POST …/freeze` (new) | `board.freeze()` |
| Reopen | `POST …/reopen` (new) | `board.reopen()` |
| Set priority | `POST …/priority` (new) | `board.setPriority()` |
| Set epic | `POST …/epic` (new) | `board.setEpic()` |
| Add row | `POST /api/console/items` (new) | `board.add()` |
| Read/refresh board | `GET /api/console/board` (new) | `board()` |
| Row detail + related | none — client-side | `flattenBoard`, `relatedByEpic` |
| Filters / focus | none — client-side | `triageRows` (pure lib) |
| Pause/resume orchestrator | `POST /api/console/agent-loop/actions` (**shipped**) | allowlisted write |
| Feedback kill/unkill | same route (**shipped**) | allowlisted write |

- The new item routes are one dispatcher (`src/app/api/console/items/[id]/[action]/route.ts`)
  mirroring the existing `/api/items/[id]/[action]` switch, and one `items` route
  for `add`. A small `lib/console-http.ts` provides the console write wrapper
  (auth via `requireConsoleProject`, `ensureProject` on first write, run command,
  return `{ ok, result, board }`) — the same shape as `lib/http.ts#handleWrite`
  but cookie-gated, so the board API's bearer contract stays untouched.
- `depends`/`owns`/`add-epic` exist in `board.ts` but are deferred to v2 (not in
  the intent's action list).

## 4. Security / containment invariants

- Every `/api/console/*` data and action route calls `requireConsoleProject`
  first: 401 on missing token, 403 on unknown token. No route skips the gate.
- Project root resolves only through `projectRoot(token → project)`; the client
  never supplies a root/path, and `PROJECT_NAME` rejects malformed names. All
  `.agents/`/`.serve/` reads are confined to that absolute, existing directory.
- No product auth anywhere — `requireSuperadmin` is never imported; the console
  uses only its own token gate.
- No arbitrary process/shell control: agent-loop actions are the fixed allowlist
  (`orchestrator-pause|resume`, `feedback-kill|unkill`), each a single atomic
  JSON write to a known harness artifact (or the harness `orchestrator-store`
  module) — no spawn, no free text. Board actions pass through `board.ts`
  validation (status-transition rules, priority enum, epic key, dependency cycle,
  ID regex); the console adds no bypass path.
- `board_token` cookie: `HttpOnly` (client JS can't read it), `SameSite=Strict`
  (CSRF hardening for the local surface), `Path=/` so the browser sends it to
  both `/console` and `/api/console/*` (a `/console`-only path would silently
  strip the cookie from every panel fetch), `Secure` only when the console is
  served over HTTPS; never stored in `localStorage`. Local-only bind
  (`127.0.0.1`) remains the deployment posture.

## 5. File layout, port vs. delete, rollout

Additions under `services/board/src`:

```
app/console/page.tsx                    # server shell: token form → authed snapshot
app/console/actions.ts (or route)      # set HttpOnly cookie, redirect token-less
app/api/console/board/route.ts          # GET board snapshot (new)
app/api/console/items/route.ts          # POST add (new)
app/api/console/items/[id]/[action]/route.ts  # POST dispatcher (new)
lib/console-http.ts                     # console write wrapper (new)
components/console/ui/*.tsx             # local primitives (button/card/badge/…)
components/console/board/{board-panel,row-detail,add-dialog,archive-dialog,freeze-dialog,card-menu}.tsx
components/console/testing/{testing-panel,layer-card}.tsx
components/console/agent-loop/agent-loop-panel.tsx
components/console/{state-error,loading}.tsx
app/globals.css (or console.module.css) # the one stylesheet
```

- **Reuse unchanged** (F-135): `lib/board.ts`, `backlog-view.ts`,
  `testing-health.ts`, `agent-loop{,-factory,-process}.ts`, `projects.ts`,
  `console-auth.ts`, `types.ts`, and the shipped `/api/console/{testing-health,
  agent-loop, agent-loop/actions}` routes.
- **Deleted from port scope**: `console-src/lib/board-service.ts`,
  `console-src/tests/*` (product-coupled). `console-src/` remains reference-only.
- **Deferred**: SSE live updates (`/api/console/events`); i18n/strings catalog;
  `depends`/`owns`/`add-epic` dialogs; the F-135 read-only inline panels are
  replaced once the client panels land (kept until then as the no-JS fallback).
- **Rollout order**: (1) local primitives + CSS; (2) console board read/write
  routes + unit tests; (3) board panel (highest value); (4) testing panel; (5)
  agent-loop panel; (6) token-entry cookie flow + containment tests; (7) replace
  read-only shell. LibraryOS forward deletion stays in the LibraryOS repo
  (ADR 0002 step 4) — out of scope here.

## 6. Test boundaries, risks, non-goals

- **Test boundary**: `services/board` has `tsx --test` unit tests only — no UI
  test harness (no Vitest/RTL). Keep all behavior in pure, testable modules
  (readers + `backlog-view` already covered). Add unit tests for (a) the console
  dispatcher's action→command mapping and (b) the `console-http` auth wrapper
  (401/403, project-from-token, cross-project rejection). Panels stay thin
  renderers over that pure logic (same pattern as the imported console).
- **Risks**: token leakage (URL/query/logs/localStorage) — mitigated by the
  cookie redirect; stale-vs-live data (`kill(0)`/zombie checks already in
  readers) — UI must render `unknown`/partial, never a fabricated pass;
  project-root mixup — the registry + `PROJECT_NAME` guard is the single source
  of truth; no product-auth bleed and no shell/spawn (allowlist only).
- **Non-goals**: no product sign-in, no product DB dependency, no i18n/RTL, no
  Tailwind/shadcn, no new dependencies, no SSE in v1, no arbitrary process
  control, no LibraryOS deletion (separate repo), no `console-src` build
  inclusion.
