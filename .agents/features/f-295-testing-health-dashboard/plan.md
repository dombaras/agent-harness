# F-295 — Superadmin Testing Health Dashboard · Implementation plan

> `execution_mode: dispatched` — multi-file web feature (new API route + lib reader + new page + panel component + nav + i18n), single coherent surface (web only, no mobile twin), one shared contract (the response type). One code persona delivers it; orchestration glue + the downstream `qa-architect` QA plan follow serially.

## Outcome framing

**Super Admin (owner/operator)** needs one trustworthy, quickly-scannable view of the testing system — what is running **now**, what was the **last recorded result** per testing layer, when it was recorded, and what failed — so they can decide when a failure needs investigation or a release should wait. **The deployment/runtime operator** opens the same page on a deployed Vercel environment and must see an honest "local telemetry unavailable" state, never a fake pass or an empty screen.

This plan delivers a new superadmin pane (`/testing`, reachable from the sidebar) that renders each of the five testing layers (static/unit, API, routes, web E2E, device E2E) as two visibly separate halves — **running now** vs **last state** — with freshness, durations, and phase-level failure detail, and degrades gracefully when developer-machine artifacts are absent.

## Data model — "running now" vs "last state" (acceptance #1–4)

Five stable layer keys, mirroring the nightly battery's phase names:

| Layer key | Last-state source (dev machine) | Running-now source |
|---|---|---|
| `static-unit` | nightly `phases[]` | serve records (a live `test:*` / nightly run) |
| `api` | nightly `phases[]` | live dev server (`app-dev`) + serve records |
| `routes` | nightly `phases[]` | live dev server + serve records |
| `web-e2e` | nightly `phases[]` | Playwright serve record |
| `device-e2e` | nightly `phases[]` + `.serve/mobile-e2e-last-run.json` | `mobile` group serve records / emulator |

Each layer renders as two **independent** objects so a stale pass is never mistaken for a run in progress (acceptance #3–4):

- `running` — `{ active: boolean, startedAt?: ISO, kind?: "dev-server" | "nightly" | "device" | "web-e2e" }`, derived from the live serve records (`.serve/<name>.pid` JSON: `pid`, `name`, `group`, `cmd`, `port`, `url`, `heavy`, `unit`, `sessionID`, `outLog`, `errLog`, `startedAt`). A serve whose process is actually alive (pid resolvable) counts as running; a stale pid file does not.
- `last` — `{ verdict: "pass" | "fail" | "unknown", recordedAt?: ISO, durationMs?: number, failures: [{ name, signature, reason }] }`, derived from `.agents/qa-runs/nightly/latest.json` (`verdict`, `phases[]` with `name`/`status`/`ms`/`output`, `failures[]` with `flow`/`phase`/`signature`/`reason`, `startedAt`/`finishedAt`/`durationMs`), with `device-e2e` additionally enriched from `.serve/mobile-e2e-last-run.json`.

Unavailable/unknown is an explicit value, not a fabricated pass (acceptance #5): a layer with no source file reads as `last: { verdict: "unknown" }` and is labelled "not observed", not "passing".

## API route + contract (decision #1)

**Route:** `GET /api/admin/testing-health/route.ts` — mirrors `app/api/admin/overview/route.ts`: `requireSuperadmin(request)` first (401/403 propagate unchanged), then aggregate and return JSON. It takes **no query/path input**, so there is no user-supplied value reaching the filesystem (no traversal surface).

**Reader module (shared contract owner):** `lib/testing-health.ts` — exports `readTestingHealth()` (server-only, `node:fs`/`node:path`) and the response types. The panel/page import the **type only** (`import type`), so a server module is safe to type-import from a client component.

**JSON response contract (shape only):**

```jsonc
{
  "environment": "development" | "deployed",
  "localArtifactsAvailable": true,
  "limitation": null | { "code": "local-telemetry-unavailable", "message": "…" },
  "generatedAt": "ISO",
  "summary": {
    "layersTotal": 5, "layersWithData": 4, "runningCount": 1,
    "lastFailCount": 3, "attention": ["api", "routes", "device-e2e"]
  },
  "layers": [
    {
      "layer": "api",
      "running": { "active": true, "startedAt": "…", "kind": "dev-server" },
      "last": { "verdict": "fail", "recordedAt": "…", "durationMs": 52740,
                 "failures": [{ "name": "F-089 …", "signature": "75c91685", "reason": "…" }] }
    }
  ]
}
```

**Local-artifact read strategy + guard (the `process.cwd()` rule):**

- All reads resolve via `path.join(process.cwd(), ".agents", …)` and `path.join(process.cwd(), ".serve", …)` — **never `__dirname`** (in the Next app router `__dirname` resolves under `.next/server/…`). `process.cwd()` is the repo checkout the dev server was launched from, which is exactly where `.agents/` and `.serve/` live.
- **Deployed guard:** `readTestingHealth()` first checks `process.env.NODE_ENV !== "development" || process.env.VERCEL` **or** `fs.existsSync(path.join(process.cwd(), ".agents")) === false` → returns a 200 with `localArtifactsAvailable: false`, `environment: "deployed"`, an empty `layers` (all `last.verdict === "unknown"`, `running.active === false`) and a populated `limitation`. It never throws, never returns a 500, and never fabricates values (acceptance #11–12).
- **Defensive reads:** every `fs` read is wrapped in try/catch; a missing or malformed artifact degrades to `unavailable`/`unknown` for that layer only (partial), not a whole-route failure. No dead-ends: the route is navigable and describes what it cannot see and what to do next.

## Page + components + nav + i18n (decision #2)

- **Page:** `app/[locale]/testing/page.tsx` — `"use client"`, wrapped in the existing `requireSuperAdmin` HOC (mirrors `app/[locale]/development/page.tsx`), renders a header + `TestingHealthPanel`.
- **Panel:** `components/superadmin/testing/TestingHealthPanel.tsx` — owns fetch (`/api/admin/testing-health`, `cache: "no-store"`), polling/refresh, and the 5 UI states: loading skeletons, empty ("no testing status recorded yet" + a run/refresh CTA), error (reuses `components/superadmin/StateError.tsx` with a Retry), ideal, partial, plus the deployed limitation banner.
- **Layer row:** `components/superadmin/testing/LayerCard.tsx` — one layer's `running` vs `last` presentation with progressive disclosure: summary row (running badge + last verdict + recorded time + duration) → expandable phase-failure detail. Reuses existing `Card`/`Badge` primitives and the dashboard `MetricCard`/`EmptyState` patterns rather than reinventing them.
- **Nav:** `components/app-sidebar.tsx` — add `{ href: "/testing", label: t("testingHealth"), icon: <distinct lucide icon, e.g. Gauge/TestTubes> }` to the `SUPER_ADMIN` routes array (line 22). Logical props only (RTL-safe; Hebrew is the RTL locale).
- **i18n:** add to `messages/en.json` + `messages/he.json` — `Sidebar.testingHealth`, and a `Superadmin.testingHealth.*` block (title, subtitle, running/last labels, verdicts `pass`/`fail`/`unknown`, `notObserved`, `unavailable`, `limitation` message + next-step, `empty`, `retry`, `refresh`, `runTesting`, layer labels). Distinct plain-language copy for the four states of #13: test failure / stale result / not observed / telemetry unavailable.

## Value-first sequence

Ordered by user value, not by layer/tech. The smallest slice that delivers the core outcome ships first.

1. **Slice 1 — "What is running now?" vs "what was the last state?" (core outcome).** The `lib/testing-health.ts` reader + `GET /api/admin/testing-health` + the minimal `TestingHealthPanel` + `LayerCard` + the sidebar entry + i18n keys. Sources: nightly `latest.json` (last state, 5 layers) + `.serve/<name>.pid` (running now) + `.serve/mobile-e2e-last-run.json` (device last). **This alone satisfies acceptance #1–4** — the operator can already answer the three questions with the current-vs-last distinction. It is the smallest shippable slice.
2. **Slice 2 — trustworthiness: the 5 UI states + deployed degradation.** Loading skeletons, empty-with-CTA, error-with-Retry, partial (missing layers labelled), and the `local-telemetry-unavailable` limitation banner (acceptance #5–12). This is what makes the dashboard *trustworthy* — never a fake pass, never a blank screen.
3. **Slice 3 — scan → diagnose + accessibility.** Progressive disclosure of phase failures, action-oriented copy, keyboard access, RTL-safe layout (acceptance #13–15).
4. **`deferred:` (phase 2, out of this feature)** — per-change `.agents/qa-runs/<id>/evidence.txt` tier results, `.serve/harness-freshness.json` (harness version), and `.serve/sessions/` lease surface are peripheral telemetry that do not advance the core outcome and are folded in only if the operator later asks for deeper per-change drill-in.

## Dispatch plan

**Code — one persona (serial), then orchestrator glue:**

1. **`frontend-engineer` → `opencode-go/deepseek-v4.1-flash`** (engineering tier; fallback `deepseek/*` per model-routing)
   - **Objective:** implement the Testing health dashboard — the local-artifact reader + superadmin API route, the `/testing` page, the panel + layer card, the sidebar entry, and the i18n keys — so the superadmin can see running-now vs last-state per layer with honest degraded behavior.
   - **Working tree:** `/home/ronen/develop/.worktrees/PublicVirtualLibrary/f-295` (branch `f-295`). run every read/write shell command with `workdir` set to the assigned worktree (or `git -C <path>` for git) — verify `git rev-parse --show-toplevel` + `git branch --show-current` before the first edit.
   - **Owned files:** `lib/testing-health.ts`, `app/api/admin/testing-health/route.ts`, `app/[locale]/testing/page.tsx`, `components/superadmin/testing/TestingHealthPanel.tsx`, `components/superadmin/testing/LayerCard.tsx`, `components/app-sidebar.tsx` (add nav entry only), `messages/en.json`, `messages/he.json` (add keys only).
   - **Read-only files:** everything else — esp. `.agents/**` (memory/skills/feature docs), `.opencode/**`, `opencode.json`, `mobile/**`, `app/api/admin/overview/route.ts`, `app/api/dev/health-strip/route.ts`, `components/superadmin/{StateError,dashboard/*}.tsx` (reference only), other pages.
   - **Shared contracts:** owns `lib/testing-health.ts` (the `TestingHealthResponse` type + `readTestingHealth()`); the route **consumes** `readTestingHealth()`; the page/panel/card **consume** the type (`import type`); the sidebar/panel/page **consume** `Sidebar.testingHealth` + `Superadmin.testingHealth.*`.
   - **Done =** `tsc --noEmit` clean **and** `npm run test:quick` green (includes the translations gate) **and** `npm run test:routes` green (route render). No `any`, no `@ts-ignore`; files under ~500 lines (extract rather than grow).
   - **Dependencies:** none (single owner of the contract).
   - **Out-of-scope:** no QA plan (qa-architect owns it), no flow-map edit, no mobile, no scope.md.

**Orchestrator-only work (main model, never a subagent):** add the new `## flow: testing-health` entry to `.agents/memory/flow-map.md` (web-only, `mobile twin: NO` — no mobile surface), re-run `npm run test:product` (green), accept the code gate (re-run `tsc --noEmit`/`test:quick`), then hand off to `qa-architect` for the QA plan.

## Product concepts applied

- **Single-pane operational health for the owner** — the Testing health page is a new pane in the superadmin command center (sidebar, alongside Dashboard / Development / Users & Communities), surfacing the testing system's health before problems erode member trust.
- **Value-led sequencing** — the current-vs-last core ships first; peripheral telemetry (per-change evidence, harness freshness, session leases) is `deferred:` because it does not advance the core outcome.
- **The 5 UI states** — ideal (#6), empty-with-CTA (#7), loading-skeleton (#8), error-with-Retry (#9), partial (#10) are each explicitly mapped in `TestingHealthPanel`.
- **Progressive disclosure** — summary strip → layer card → expandable phase-failure detail, so the operator moves from overview to diagnosis without losing the current-vs-last distinction (#14).
- **No dead-ends** — empty state offers "run/refresh testing", error offers Retry, deployed limitation states the next step (#7/#9/#12).
- **Trust signals over vanity metrics** — freshness + the running-vs-last separation is the trust signal; a stale pass is never rendered as "healthy" (#3–4, #13).
- **Mobile-first end-user** — the member experience is the mobile app; this is a web-only operator surface with no mobile twin (recorded in flow-map).

## Risk flags

- **None blocking.** The only judgment call already decided: a "running" layer is one whose `.serve/<name>.pid` process is *actually alive* (stale pid files are pruned by `serve.js`); the implementer should reuse `serve.js`'s liveness probe rather than trusting a pid file alone. If a richer "in-flight run" signal is later wanted (e.g. the mobile-E2E job record under `/tmp/opencode/mobile-e2e-jobs/`), it is a phase-2 addition, not this feature.

## Reference waivers (F-135 import)

These paths are product-relative in the original LibraryOS checkout (ADR 0002 import).
They are intentionally absent in agent-harness; the live equivalents live under `services/board/`.

waived-ref: .serve/mobile-e2e-last-run.json reason: imported from LibraryOS by F-135 (ADR 0002); product-relative path intentionally absent in agent-harness
waived-ref: app/api/admin/overview/route.ts reason: imported from LibraryOS by F-135 (ADR 0002); product-relative path intentionally absent in agent-harness
waived-ref: lib/testing-health.ts reason: imported from LibraryOS by F-135 (ADR 0002); product-relative path intentionally absent in agent-harness
waived-ref: .next/server/… reason: imported from LibraryOS by F-135 (ADR 0002); product-relative path intentionally absent in agent-harness
waived-ref: app/[locale]/testing/page.tsx reason: imported from LibraryOS by F-135 (ADR 0002); product-relative path intentionally absent in agent-harness
waived-ref: app/[locale]/development/page.tsx reason: imported from LibraryOS by F-135 (ADR 0002); product-relative path intentionally absent in agent-harness
waived-ref: components/superadmin/testing/TestingHealthPanel.tsx reason: imported from LibraryOS by F-135 (ADR 0002); product-relative path intentionally absent in agent-harness
waived-ref: components/superadmin/StateError.tsx reason: imported from LibraryOS by F-135 (ADR 0002); product-relative path intentionally absent in agent-harness
waived-ref: components/superadmin/testing/LayerCard.tsx reason: imported from LibraryOS by F-135 (ADR 0002); product-relative path intentionally absent in agent-harness
waived-ref: components/app-sidebar.tsx reason: imported from LibraryOS by F-135 (ADR 0002); product-relative path intentionally absent in agent-harness
waived-ref: messages/en.json reason: imported from LibraryOS by F-135 (ADR 0002); product-relative path intentionally absent in agent-harness
waived-ref: messages/he.json reason: imported from LibraryOS by F-135 (ADR 0002); product-relative path intentionally absent in agent-harness
waived-ref: latest.json reason: imported from LibraryOS by F-135 (ADR 0002); product-relative path intentionally absent in agent-harness
waived-ref: opencode-go/deepseek-v4.1-flash reason: imported from LibraryOS by F-135 (ADR 0002); product-relative path intentionally absent in agent-harness
waived-ref: app/api/admin/testing-health/route.ts reason: imported from LibraryOS by F-135 (ADR 0002); product-relative path intentionally absent in agent-harness
waived-ref: app/api/dev/health-strip/route.ts reason: imported from LibraryOS by F-135 (ADR 0002); product-relative path intentionally absent in agent-harness
waived-ref: serve.js reason: imported from LibraryOS by F-135 (ADR 0002); product-relative path intentionally absent in agent-harness
