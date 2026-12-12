# F-173 — tests

status: planned

Intent-level acceptance tests and minimal verification tiers. Canonical diff coverage map, T1–T10 audit, and `qa-runner` handoff live in `.agents/qa-plans/F-173.md` — never duplicate them here.

## Acceptance verification mapping

- **Top-level view split & `?view=loop` alias (`ConsoleShell`, `services/board/src/app/console/page.tsx`, `services/board/src/lib/console-handoff.ts`):** `services/board/src/lib/console-handoff.test.ts` proves case-insensitive `?view=dev`, `?view=heal`, `?view=loop`, and `?view=testing` handoff whitelisting with HttpOnly cookie and token stripping; `services/board/src/app/console/page.tsx` maps `loop` to `dev` (checked by `npm run lint`, `npm run build`, and `:3021` live smoke).
- **Zero cross-loop bleed (`DevLoopWorkspace`, `HealLoopWorkspace`):** `AgentLoopPanel` mounts `DevLoopWorkspace` or `HealLoopWorkspace` strictly by mode; verified by `npm run lint`, `npm run build`, `npm run test:quality`, and live `:3021` inspection.
- **Feature artifact drill-down (`services/board/src/lib/agent-loop-artifacts.ts`, `artifacts` route, `FeatureInspectorDrawer` / `FeatureArtifactsTab`):** `services/board/src/lib/agent-loop-artifacts.test.ts` proves `^F-\d+$` validation, sibling worktree precedence/fallback, symlink & traversal rejection, 24 KB UTF-8 boundary-safe truncation, and route 401/403/400/200 enforcement; `npm run build` + `:3021` smoke verify drawer rendering.
- **Live runner log & operations telemetry (`services/board/src/lib/agent-loop-log.ts`, `runner-log` route, `OperationsDock`, `RunnerLogView`):** `services/board/src/lib/agent-loop-log.test.ts` proves line clamping `[1, 500]`, 128 KB bounded tailing, symlink rejection, route 401/403/200 auth, and `landLock` / live `.serve/*.pid` / `aimd` projection.
- **Heal freshness, scorecard & Dev-station handoff (`services/board/src/lib/agent-loop-heal.ts`, `services/board/src/lib/agent-loop.ts`, `HealLoopWorkspace`):** `services/board/src/lib/agent-loop-log.test.ts` and `services/board/src/lib/agent-loop.test.ts` prove 6-source freshness classification, scorecard traversal guard, `devStatus` linkage, and `handoffQueue` ordering.
- **Mission Control theme & 5 UI states (`services/board/src/app/console/console.css`, `services/board/src/components/console/agent-loop/PanelStates.tsx`):** Verified via `cd services/board && npm run build` and post-finalize `:3021` live-smoke across loading, empty, error, partial, and populated states in light and dark modes.
