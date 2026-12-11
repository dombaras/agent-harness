# F-399 — Superadmin "Agent loop" tab — Technical scope

status: scoped
owner: system-architect
predecessor: `.agents/features/f-399-agent-loop-tab/intent.md`

This tab adds one read view plus a bounded control surface over the artifacts the
autonomous development loop already writes. It follows the Testing-health
precedent (F-295) end to end: a server-only reader owns the response contract and
degrades to an explicit "local telemetry unavailable" response on deployed
environments. It changes no loop policy, no database schema, and no loop CLI.

## Technical constraints

1. **Server-only contract owner.** `lib/agent-loop.ts` owns the response types and
   the artifact mapping. The client imports it **type-only**, so its `node:fs`
   usage is safe from a `"use client"` component. It never throws: a missing or
   malformed artifact degrades that lane to `unknown`; a totally unobserved set
   yields `unknown`, never a false healthy.
2. **No database, schema, or migration.** The reader reads files; controls write
   only existing harness state fields. No Prisma model, no new persisted store.
3. **No policy-semantics change.** Kill switch, pause state, freshness windows,
   and queue order are read as the loop wrote them; the view never reclassifies.
4. **Deployed guard.** `environment: "deployed"` when `NODE_ENV !== "development"`,
   `VERCEL` is set, or the checkout has no `.agents/` directory. The response is
   HTTP 200 with `limitation.code: "local-telemetry-unavailable"` and every control
   unavailable.
5. **Fixed-write controls only.** A control maps to one allowlisted write on an
   existing artifact (orchestrator `paused`, feedback `kill_switch`). There is no
   process spawn, no shell, no client-supplied path/command, and no free text.
6. **Superadmin only.** Both endpoints call `requireSuperadmin`; controls also
   require a local development checkout.
7. **Additive scope.** Existing routes, panels, and catalogs are untouched except
   the additive edits in §Blast radius.

## Blast radius

### Files added

- `lib/agent-loop.ts` — server-only reader, response types, and pure
  verdict/lane/timeline/queue/metric/control builders.
- `app/api/admin/agent-loop/route.ts` — superadmin-gated `GET` snapshot.
- `app/api/admin/agent-loop/actions/route.ts` — superadmin + local-development
  `POST` for the allowlisted interventions.
- `app/[locale]/agent-loop/page.tsx` — server-side guard + page-scoped catalog.
- `app/[locale]/agent-loop/agent-loop-view.tsx` — `requireSuperAdmin` shell +
  header.
- `components/superadmin/agent-loop/AgentLoopPanel.tsx` — fetch, visibility poll,
  five UI states, lanes/timeline/queue/metrics/controls.
- `scripts/qa/tests/f-399-agent-loop.test.ts` — hermetic reader suite.

### Files edited (additive only)

- `components/app-sidebar.tsx` — one SUPER_ADMIN route entry.
- `lib/page-messages.ts` — `PAGE_MESSAGES.agentLoop`.
- `messages/en.json`, `messages/he.json` — `Sidebar.agentLoop` and the
  `Superadmin.agentLoop` subtree.
- `package.json` — wire the new test into `test:quick`.

### Sibling surfaces

`.agents/memory/flow-map.md` registers no flow for this operational tab. It is
web-only: no mobile twin and no second page. The only shared shell surface is the
sidebar, whose existing links and variants are unchanged.

## Data-model / API impact

- **Data model: none.**
- **API:** one superadmin endpoint pair.
  - `GET /api/admin/agent-loop` → `AgentLoopResponse` (verdict, current activity,
    five lanes, newest-first timeline, queue, metrics, controls, source status).
  - `POST /api/admin/agent-loop/actions` → one of `orchestrator-pause`,
    `orchestrator-resume`, `feedback-kill`, `feedback-unkill`; 400 on an unknown
    action, 403 outside local development.

## Reader contract — `lib/agent-loop.ts`

- `AGENT_LANES = ["run-loop", "heal", "feedback", "nightly", "orchestrator"]`.
- Each lane carries `status` (`running`/`paused`/`idle`/`unknown`), `lastResult`
  (`pass`/`fail`/`unknown`), `lastAt`, a bounded `detail`, and `stale`.
- `verdict.overall` is `attention` on any lane failure, stale/missing lane, or
  pause; `unknown` when no lane has a usable observation; `healthy` only when
  every lane is observed, fresh, unpaused, and non-failing.
- `timeline` merges nightly failures, orchestrator transitions/landings, and the
  auto-resume heartbeat, newest first (cap 25).
- `queue` is the orchestrator's active jobs in the loop's own order; the first is
  `next`; blocked items keep their existing reason.
- `metrics` surface heal samples and nightly duration with value/unit/source/
  observedAt; provider cost is explicitly `null` + `partial`, never invented.
- `controls` lists each fixed action with `available` + `reason`.

## UI contract

- Route `/agent-loop`, server-guarded, shipping only `PAGE_MESSAGES.agentLoop`.
- Namespace `Superadmin.agentLoop` in both catalogs (en + he).
- Five states + limitation: loading skeletons, error + retry, empty-with-hint,
  ideal/partial lanes, and the deployed limitation banner with no controls.
- RTL-safe for `he` via logical utilities (`ms-`/`me-`, `text-start`).
- 30 s visibility poll; verdict/current activity lead, detail is progressively
  disclosed; controls are disabled with the reason when unavailable and require a
  confirmation naming the target and effect.

## Decisions

1. **Authoritative artifact per lane** — each lane reads that lane's existing
   `latest`/`state`/policy/heartbeat artifact; CLIs are not re-invoked at read
   time.
2. **Refresh cadence** — 30 s visibility poll; per-lane TTLs live as reader
   constants.
3. **Cost** — only recorded samples are shown; provider-cost totals are labeled
   unavailable.
4. **Controls** — exactly the four idempotent fixed writes; loop triggers and
   queue mutations are out of v1, served by refresh/re-read.

## Residual risks

1. **Artifact drift** — a shape rename surfaces as `unknown`, not a crash.
2. **Worktree artifacts** — a feature worktree may lag the main checkout's
   handoff/heartbeat; the lane reports `unknown` until the next checkpoint.
3. **Control side effects** — a pause is machine-wide for every worktree; the
   confirmation copy names that.

## Reference waivers (F-135 import)

These paths are product-relative in the original LibraryOS checkout (ADR 0002 import).
They are intentionally absent in agent-harness; the live equivalents live under `services/board/`.

waived-ref: lib/agent-loop.ts reason: imported from LibraryOS by F-135 (ADR 0002); product-relative path intentionally absent in agent-harness
waived-ref: app/api/admin/agent-loop/route.ts reason: imported from LibraryOS by F-135 (ADR 0002); product-relative path intentionally absent in agent-harness
waived-ref: app/api/admin/agent-loop/actions/route.ts reason: imported from LibraryOS by F-135 (ADR 0002); product-relative path intentionally absent in agent-harness
waived-ref: app/[locale]/agent-loop/page.tsx reason: imported from LibraryOS by F-135 (ADR 0002); product-relative path intentionally absent in agent-harness
waived-ref: app/[locale]/agent-loop/agent-loop-view.tsx reason: imported from LibraryOS by F-135 (ADR 0002); product-relative path intentionally absent in agent-harness
waived-ref: components/superadmin/agent-loop/AgentLoopPanel.tsx reason: imported from LibraryOS by F-135 (ADR 0002); product-relative path intentionally absent in agent-harness
waived-ref: scripts/qa/tests/f-399-agent-loop.test.ts reason: imported from LibraryOS by F-135 (ADR 0002); product-relative path intentionally absent in agent-harness
waived-ref: components/app-sidebar.tsx reason: imported from LibraryOS by F-135 (ADR 0002); product-relative path intentionally absent in agent-harness
waived-ref: lib/page-messages.ts reason: imported from LibraryOS by F-135 (ADR 0002); product-relative path intentionally absent in agent-harness
waived-ref: messages/en.json reason: imported from LibraryOS by F-135 (ADR 0002); product-relative path intentionally absent in agent-harness
waived-ref: messages/he.json reason: imported from LibraryOS by F-135 (ADR 0002); product-relative path intentionally absent in agent-harness
