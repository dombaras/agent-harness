# F-173 — plan

status: planned

**Outcome framing:** Give the harness operator and reviewer two clean, zero-bleed Mission Control workspaces (`Dev loop` and `Heal loop`) with one-click Heal-to-Dev handoff tracking, deep feature artifact inspection, live runner log tailing, and host capacity and lock visibility so every autonomous job and self-heal fix is observable and actionable from one console without running CLI commands.

## Value-first sequence

1. **Slice A — Server view-model enrichment, safe drill-down APIs, and hermetic tests** *(actor: operator inspecting active factory jobs, heal policy, sources, and host capacity; outcome: truthful, complete snapshot and bounded drill-down endpoints ready before UI consumes them — smallest verifiable slice that lands first)*:
   - Enrich `FactoryItem`, `HealView`, `HealItemView`, and `AgentLoopResponse` (`operations` capacity, lander lock, AIMD window, runner log preview, 6 source freshness checks, HHI and SLO scorecard, live Dev-station status on heal items, and `handoffQueue`).
   - Add two cookie-authenticated, path-traversal-safe read-only endpoints (`GET /api/console/agent-loop/artifacts?feature=F-173` and `GET /api/console/agent-loop/runner-log?lines=200`) and extend console view routing (`board`, `dev`, `heal`, `testing`, mapping `?view=loop` to `dev`).
2. **Slice B — Separated Dev Loop & Heal Loop workspaces, slide-over drawers, and Mission Control theme** *(actor: operator triaging intake, approving or retrying pipeline jobs, monitoring runner logs, and promoting or inspecting Heal fixes; outcome: zero cross-loop bleed, deep inspection without leaving the console, seamless Dev, Heal, and Board cross-jumps)*:
   - Replace the unified `Software factory` tab with dedicated `Dev loop` and `Heal loop` top-level tabs sharing a single snapshot and polling hook (`useAgentLoop`).
   - Build `DevLoopWorkspace` (1-row Command Bar, Actionable Attention Strip, collapsible and filterable Intake Rail + 5-station horizontal pipeline, slide-over Feature Inspector Drawer with on-demand artifact tabs, and 3-tab Bottom Operations Dock) and `HealLoopWorkspace` (1-row Command Bar + Safety Guards, 6-source Freshness Strip, Dev-Loop Handoff Queue with live Dev station badges and 1-click "Send to Dev loop" or "Inspect in Dev loop", 4-column Fix Items Board + slide-over Heal Detail Drawer, HHI and SLO Scorecard, and filtered timeline).
   - Prune the 13 superseded single-panel cards that clash with the split workspace layout.
3. **Slice C — QA coverage map, tier execution, production build, and live verification** *(actor: operator and release reviewer; outcome: zero regressions across existing board, agent-loop, and handoff contracts, verified clean TypeScript and Next.js build, and live `:3021` console verification)*.

## Product concepts applied

- **The 5 UI states** — every surface (Dev pipeline, Intake rail, Feature Inspector Drawer, Artifact tabs, Runner log viewer, Heal Handoff Queue, Heal board, Scorecard, and deployed limitation banner) implements explicit loading skeletons, empty-with-CTA or hint states, partial or unavailable states (never fabricating zero for missing metrics or stale artifacts), error + retry recovery, and ideal populated rendering.
- **Progressive disclosure** — high-frequency controls (`Start runner`, `Pause` & `Resume`, `Approve plan`, `Retry`, `Take`, `Send to Dev loop`, `Inspect in Dev loop`, `Kill switch`) stay 1-click on the surface with inline 2-step confirmation for destructive controls; deep metadata (full transition history, markdown feature docs, repro prompts, attempt logs, host PIDs, AIMD state) lives in slide-over drawers and the 3-tab Operations Dock.
- **No dead-ends** — Heal items linked to active Dev jobs show live Dev station pills and jump straight into the Dev loop's Feature Inspector Drawer; features jump back to their Board row; stale lander locks, failed jobs, and missing or unconfigured controls state their exact reason and remediation path.
- **RTL & accessibility** — native `<dialog>` powers both `Dialog` and the new inline-end `Drawer` primitive (browser focus trap, `Escape` close, backdrop click close); all CSS uses logical properties (`margin-inline-start`, `inset-inline-end`, `padding-inline`, `border-inline-start`) across both light and dark color schemes.

## Architecture & exact contracts

### 1. Top-level tabs & view routing (`board` | `dev` | `heal` | `testing`)

| File | Contract |
|---|---|
| `services/board/src/components/console/ConsoleShell.tsx` | Top-level `ConsoleView = "board" | "dev" | "heal" | "testing"`. Tabs render `Board`, `Dev loop`, `Heal loop`, `Testing` in that order. Holds shared cross-tab focus state (`boardFocus`, `devFocusFeature`, `healFocusId`) so `onSelectFeature(id)` jumps to `board`, `onInspectInDev(feature)` jumps to `dev` and opens `FeatureInspectorDrawer`, and `onInspectInHeal(healId)` jumps to `heal` and opens `HealDetailDrawer`. |
| `services/board/src/app/console/page.tsx` | `consoleView(value)` accepts `"board"`, `"dev"`, `"heal"`, `"testing"` (case-insensitive) and maps `"loop"` to `"dev"` for backwards compatibility with LibraryOS handoff links; unknown values remain `undefined` (defaults to `"board"` in `ConsoleShell`). |
| `services/board/src/lib/console-handoff.ts` | `VIEWS` whitelist expands to `["board", "dev", "heal", "testing", "loop"]`. Keeps `"loop"` as fallback when `?view=` is absent or invalid (preserving existing `console-handoff.test.ts` contract and LibraryOS handoff links, which `page.tsx` maps to `"dev"`). |

### 2. Backend contracts (Slice A)

| File | Symbol / Endpoint | Exact Contract |
|---|---|---|
| `services/board/src/lib/agent-loop-factory.ts` | `FactoryJob`, `FactoryItem`, `FactoryHistoryEntry`, `FactoryArtifactChecklist`, `isLandLockLive` | Keep `FACTORY_STATIONS = ["intake", "design", "implement", "verify", "land", "deploy"]` unchanged. Enrich `FactoryJob` input with `id`, `priority`, `branch`, `worktree`, `baseSha`, `owned`, `contracts`, `dependsOn`, `attempts`, `retryBudget`, `steps`, `step`, `gate`, `landedSha`, `deploy`, `readyAt`, `updatedAt`, `history`. Enrich `FactoryItem` with `jobId: string | null`, `priority: string | null`, `risk: string | null`, `steps: string[] | null`, `step: number | null`, `attempts: number`, `retryBudget: number | null`, `branch: string | null`, `worktree: string | null`, `owned: string[]`, `contracts: string[]`, `dependsOn: string[]`, `gate: string | null`, `landedSha: string | null`, `deploy: string | null`, `enqueuedAt: string | null`, `updatedAt: string | null`, `history: FactoryHistoryEntry[]`, `artifacts: FactoryArtifactChecklist | null`, plus populate `task`, `boardPriority`, and `boardKind` from `matchedRow` on journaled items. Accept optional `artifactsByFeature?: Record<string, FactoryArtifactChecklist>` in `FactoryViewInput`. Export `isLandLockLive(rec, now)`. |
| `services/board/src/lib/agent-loop-artifacts.ts` | `readFeatureArtifactChecklist`, `readFeatureArtifacts`, `FeatureArtifactsResponse`, `ArtifactEntry` | Server-only pure/fs helper. Validates feature ID via `normalizeFeatureId` (`^F-\d+$`). Resolves base root: uses optional `worktreeHint` (or standard sibling `<dirname(root)>/.worktrees/<basename(root)>/<id-lower>`) ONLY if `realpathSync` resolves inside the parent `.worktrees` directory or equals `realpath(root)`, otherwise falls back to `root`. Resolves slug by matching `meta.json` `id` or `feature` under `.agents/features/` (fallback prefix `<id-lower>-` or exact `<id-lower>`), verifying slug `realpathSync` stays inside `.agents/features/`. Reads fixed allowlist ONLY: `intent`, `scope`, `diagnosis`, `plan`, `tests`, `qaPlan` (`.agents/qa-plans/<ID>.md`), `handoff` (`.agents/handoffs/<ID>.md`). Rejects symlinks escaping `.agents`. Caps each content read at `MAX_ARTIFACT_BYTES = 24_576` (24 KB) with `{ exists, path, bytes, truncated, updatedAt, content }`. |
| `services/board/src/lib/agent-loop-log.ts` | `readRunnerLogTail`, `RunnerLogResponse` | Server-only tail reader for the project orchestrator `runner.log` (`.serve/orchestrator/runner.log`). Verifies `realpathSync` containment inside the `.serve` orchestrator dir. Clamps `lines` to `1..500` (default `200`). Reads at most trailing `131_072` bytes (128 KB) via positioned `fs.readSync`. Returns `{ available, path: ".serve/orchestrator/runner.log", lines, totalLines, truncated, updatedAt }`. |
| `services/board/src/lib/agent-loop-heal.ts` | `buildHealView`, `readHealSourcesFreshness`, `readHealScorecard`, `HealPolicyMode`, `HealSourceFreshness`, `HealScorecard`, `HealScorecardRow`, `HealAttemptDetail`, `HealDevStatus`, `HealItemView`, `HealView` | Extracted from `agent-loop.ts` (and re-exported by `agent-loop.ts`) to keep both modules well below 1000 lines. Reads `.agents/heal.json` (`mode`: `observe`, `assist`, `auto`, `off`, `unknown`; `source_freshness_sec`), evaluates all 6 implemented sources (`nightly`, `gate`, `doctor`, `drift`, `ci`, `uat`) with `fresh`, `stale`, `unobserved`, `invalid` statuses matching heal-sources.js rules, parses `latest.json` `report` path (containment checked inside `.agents/qa-runs/heal/`) into `HealScorecard` (`generatedAt`, `hhi`, `trend`, `windowDays`, `sampleCount`, `safetyViolation`, `topDriver`, `observedCount`, `totalCount`, `rows`). Enriches `HealItemView` with `signature`, `repro`, `errorSnippet`, `evidencePointer`, `tier`, `riskReason`, `attemptHistory`, `boardRow`, and `devStatus` (live Dev station, phase, state, running, worker, elapsedMs derived from active `FactoryView` stations). Populates `handoffQueue` (actionable product fixes ordered: `readyForDev`, active in Dev loop, `awaitingBoardRow`). |
| `services/board/src/lib/agent-loop.ts` | `AgentLoopResponse`, `AgentOperations`, `LandLockSummary`, `LiveServeInfo`, `AimdSummary`, `RunnerLogPreview`, `readAgentLoop` | Preserves all existing `AgentLoopResponse` fields and exact `OrchestratorSummary` keys (`status`, `paused`, `reason`, `detail`, `since`, `activeCount`, `queuedCount`, `nextFeature`). Adds `operations: AgentOperations`: `landLock` (using `isLandLockLive`), `serves` (live serve `.pid` records with `name`, `pid`, `group`, `cmd`, `heavy`, `port`, `startedAt`), `aimd` (`orchestratorState.aimd` normalized), and `runnerLog` (`readRunnerLogTail(root, 20)` preview). Passes `factory` station index and `readFeatureArtifactChecklist` into `buildFactoryView` and `buildHealView`. Re-exports Heal symbols for callers and tests. |
| `services/board/src/app/api/console/agent-loop/artifacts/route.ts` | `GET /api/console/agent-loop/artifacts?feature=F-173` | Cookie or token-gated via `requireConsoleProject`, `force-dynamic`, `runtime = "nodejs"`. Validates `feature` (`400` if invalid or missing), resolves `projectRoot`, looks up optional `worktree` from orchestrator state best-effort, returns `200` JSON `FeatureArtifactsResponse`. |
| `services/board/src/app/api/console/agent-loop/runner-log/route.ts` | `GET /api/console/agent-loop/runner-log?lines=200` | Cookie or token-gated via `requireConsoleProject`, `force-dynamic`, `runtime = "nodejs"`. Clamps `lines` (`200` default), calls `readRunnerLogTail(root, lines)`, returns `200` JSON `RunnerLogResponse`. |

### 3. Frontend workspaces, drawers & CSS contracts (Slice B)

| File | Role |
|---|---|
| `services/board/src/components/console/primitives.tsx` | Add `Drawer` primitive backed by native `<dialog className="c-drawer">` with `showModal()`, `Escape` close, backdrop click close (`e.target === ref.current`), and `labelledBy`. Keep existing `Dialog`, `Badge`, `Button`, `Card`, `Skeleton`, `Input`, `Select`, `Field`, `Icon` intact; add needed icon paths (`terminal`, `file-text`, `lock`, `cpu`, `layers`, `chevron-right`, `chevron-left`, `arrow-up-right`) without external packages. |
| `services/board/src/app/console/console.css` | Expand with Mission Control light + `@media (prefers-color-scheme: dark)` custom properties, `.c-drawer` inline-end slide-over sheet (`width: min(680px, 100vw)`), `.c-workspace-split` (collapsible Intake Rail + 5-column horizontal Dev pipeline), `.c-pipeline-board`, `.c-pipeline-col`, `.c-pipeline-card`, `.c-step-dots` (Design sub-steps), `.c-ops-dock` (3-tab bottom Operations Dock + `.c-log-view` monospace log box), `.c-source-strip` (6 source freshness pills), `.c-handoff-queue`, `.c-scorecard-table`, and responsive single-column breakpoints. All spacing and positioning use logical CSS properties. |
| `services/board/src/components/console/strings.ts` | Update `S.shell.tabs` to `{ board: "Board", dev: "Dev loop", heal: "Heal loop", testing: "Testing" }` and add structured copy namespaces under `S.agentLoop` for `devCommand`, `intakeRail`, `pipeline`, `inspector`, `operationsDock`, `healWorkspace`, `sources`, `handoffQueue`, `healDrawer`, and `scorecard`. |
| `services/board/src/components/console/agent-loop/useAgentLoop.ts` | Client hook owning `GET /api/console/agent-loop` fetch, 30s `startVisibilityPoll`, `refresh`, single-flight `busyKey` + `runAction`, `preview` state, and action gate derivation. |
| `services/board/src/components/console/agent-loop/AgentLoopPanel.tsx` | Thin mode-switched wrapper (`mode: "dev" | "heal"`) using `useAgentLoop()`, rendering shared `PanelSkeleton`, `LoadFailedCard`, or `limitation` alert, and mounting strictly `<DevLoopWorkspace />` or `<HealLoopWorkspace />` with cross-tab jump callbacks. |
| `services/board/src/components/console/agent-loop/OriginBadge.tsx` | Extracted shared origin badge (`Board`, `Heal fix`, `Feedback fix` + optional clickable or copyable `healId` jump). |
| `services/board/src/components/console/agent-loop/DevLoopWorkspace.tsx` + `services/board/src/components/console/agent-loop/DevCommandBar.tsx` + `services/board/src/components/console/agent-loop/IntakeRail.tsx` + `services/board/src/components/console/agent-loop/DevPipelineBoard.tsx` + `services/board/src/components/console/agent-loop/FeatureInspectorDrawer.tsx` + `services/board/src/components/console/agent-loop/OperationsDock.tsx` | Complete separated Dev Loop workspace: (1) 1-row Command Bar (`Autonomy`, `Runner`, `Budget`, `Start runner`, `Pause` & `Resume`, `Preview run`, `Runner log` quick toggle, `Refresh`) + inline preview result; (2) Attention Strip (`AttentionList.tsx`, only when `attention.length > 0`); (3) Collapsible and filterable Intake Rail (`All`, `Heal fixes`, `Feedback`, `Board` + search + 1-click `Take` + inspect) alongside Horizontal 5-Station Pipeline (`Design`, `Implement`, `Verify`, `Land`, `Deploy`) with step dots, retry badges, worker and runtime, elapsed time, hold reason, and primary action; (4) Slide-over `FeatureInspectorDrawer` (lifecycle stepper, transition history, workspace and git metadata, quick actions, and on-demand artifact viewer tabs fetching `GET /api/console/agent-loop/artifacts`); (5) Compact 3-tab `OperationsDock` (`Timeline`, `Runner log` fetching `GET /api/console/agent-loop/runner-log`, `Capacity & health` showing `landLock`, `serves`, `aimd`, and `factory.health`). |
| `services/board/src/components/console/agent-loop/HealLoopWorkspace.tsx` + `services/board/src/components/console/agent-loop/HealCommandBar.tsx` + `services/board/src/components/console/agent-loop/SourceFreshnessStrip.tsx` + `services/board/src/components/console/agent-loop/HealHandoffQueue.tsx` + `services/board/src/components/console/agent-loop/HealBoard.tsx` + `services/board/src/components/console/agent-loop/HealDetailDrawer.tsx` + `services/board/src/components/console/agent-loop/HealScorecard.tsx` | Complete separated Heal Loop workspace: (1) 1-row Command Bar + Safety Guards strip (`mode`, `killSwitch`, `breakerUntil`, `redMain`, `errorBudgetFrozen`, `consecutiveFailures`, kill-switch toggle, refresh); (2) 6-pill `SourceFreshnessStrip`; (3) `HealHandoffQueue` with 1-click "Send to Dev loop" (`orchestrator-take` on `boardFeature`), awaiting-board-row status, and live `devStatus` pill + "Inspect in Dev loop" jump button; (4) 4-column `HealBoard` (`Classified`, `In repair`, `Blocked`, `Closed`) opening `HealDetailDrawer` (error snippet, repro, playbook, full `attemptHistory`, board and Dev links); (5) `HealScorecard` (HHI, trend, top driver, KPI and SLO rows) + filtered Heal, Nightly, and Feedback `TimelineCard` + `LanesSection`. |

### 4. Legacy pruning (Slice B cleanup)

Remove superseded monolithic and v1 cards in services/board/src/components/console/agent-loop once Slice B components replace them (zero orphan exports left for `test:quality`):
- `services/board/src/components/console/agent-loop/RunBanner.tsx`
- `services/board/src/components/console/agent-loop/VerdictCard.tsx`
- `services/board/src/components/console/agent-loop/RunActions.tsx`
- `services/board/src/components/console/agent-loop/OrchestratorCard.tsx`
- `services/board/src/components/console/agent-loop/BudgetCard.tsx`
- `services/board/src/components/console/agent-loop/FactorySection.tsx`
- `services/board/src/components/console/agent-loop/FactoryStationCard.tsx`
- `services/board/src/components/console/agent-loop/IntakeStationCard.tsx`
- `services/board/src/components/console/agent-loop/PipelineRail.tsx`
- `services/board/src/components/console/agent-loop/FactoryHealthCard.tsx`
- `services/board/src/components/console/agent-loop/HealSection.tsx`
- `services/board/src/components/console/agent-loop/FeedbackControls.tsx`
- `services/board/src/components/console/agent-loop/MetricsSection.tsx`

Keep and reuse: `actions.ts`, `labels.ts`, `preview.ts`, `types.ts`, `FeatureLink.tsx`, `ControlButton.tsx`, `AttentionList.tsx`, `PreviewResult.tsx`, `PanelStates.tsx`, `TimelineQueueCards.tsx` (trimmed to `TimelineCard`), `LanesSection.tsx`.

## Dispatch plan

`execution_mode: dispatched`

### Entry 1 — Slice A: Backend Data Model, Safe Drill-Down APIs & Unit Tests
- **persona → model:** `frontend-engineer → engineering (opencode-go/deepseek-v4.1-flash#high / agy: inherit)` *(see Risk flags on `agy-persona-lib` write-ACL path globs)*
- **Objective:** Expand the agent-loop view-models, add safe read-only artifact and runner-log API endpoints, extend console view routing (`dev`, `heal`, `loop` alias), and lock all invariants with hermetic unit tests so Slice B and the operator console receive complete, path-safe backend truth.
- **Working tree:** `/home/ronen/develop/.worktrees/agent-harness/f-173` (branch `f-173`) — run every read/write shell command with `workdir` set to `/home/ronen/develop/.worktrees/agent-harness/f-173` (or `git -C` for git). Verify `git rev-parse --show-toplevel` and `git branch --show-current` before the first edit and confirm both match.
- **Owned files:**
  - `services/board/src/lib/agent-loop-factory.ts`
  - `services/board/src/lib/agent-loop-artifacts.ts` (new)
  - `services/board/src/lib/agent-loop-log.ts` (new)
  - `services/board/src/lib/agent-loop-heal.ts` (new)
  - `services/board/src/lib/agent-loop.ts`
  - `services/board/src/lib/console-handoff.ts`
  - `services/board/src/app/console/page.tsx`
  - `services/board/src/app/api/console/agent-loop/artifacts/route.ts` (new)
  - `services/board/src/app/api/console/agent-loop/runner-log/route.ts` (new)
  - `services/board/src/lib/agent-loop.test.ts`
  - `services/board/src/lib/agent-loop-artifacts.test.ts` (new, with `// test-wiring-waived:` header)
  - `services/board/src/lib/agent-loop-log.test.ts` (new, with `// test-wiring-waived:` header)
  - `services/board/src/lib/console-handoff.test.ts`
- **Read-only files:** services/board/src/components/console, services/board/src/app/console/console.css, services/board/console-src, scripts/qa/orchestrator-store.js, scripts/qa/heal-sources.js, scripts/qa/heal-lib.js, `.agents/memory/**`, `.agents/rules/**`, `.agents/skills/**`.
- **Shared contracts:**
  - `owns`: `FactoryItem`, `FactoryArtifactChecklist`, `AgentLoopResponse`, `AgentOperations`, `HealView`, `HealItemView`, `HealSourceFreshness`, `HealScorecard`, `FeatureArtifactsResponse`, `RunnerLogResponse`, `ConsoleView` handoff mapping.
  - `consumes`: `normalizeFeatureId` (`services/board/src/lib/console-orchestrator.ts`), `requireConsoleProject` (`services/board/src/lib/console-auth.ts`), `projectRoot` (`services/board/src/lib/projects.ts`), `factoryOriginOf` (`services/board/src/lib/agent-loop-origin.ts`), `isProcessAlive` (`services/board/src/lib/agent-loop-process.ts`), `readRunnerLock` (`services/board/src/lib/orchestrator-runner-lock.ts`).
- **Done =** `cd services/board && npm run lint && npm test` exits 0 with all existing F-399, F-138, F-157, F-168, F-169, and CONSOLE-HANDOFF assertions passing plus new tests covering path-traversal rejection, artifact truncation, worktree resolution, runner-log line clamping and tailing, 6-source freshness, HHI and SLO scorecard parsing, `devStatus` + `handoffQueue`, `operations` (`landLock`, `serves`, `aimd`), and `console-handoff` `?view=dev`, `?view=heal`, and `?view=loop`.
- **Dependencies:** None (executes first).

### Entry 2 — Slice B: Separated Dev Loop & Heal Loop Workspaces, Drawers & Mission Control Theme
- **persona → model:** `frontend-engineer → engineering (opencode-go/deepseek-v4.1-flash#high / agy: inherit)` *(see Risk flags on `agy-persona-lib` write-ACL path globs)*
- **Objective:** Redesign the console UI into separated `Dev loop` and `Heal loop` workspaces with slide-over Feature and Heal drawers, artifact and runner-log drill-downs, capacity and lock panel, Heal-to-Dev handoff tracking, and Mission Control light and dark CSS so the operator controls both loops with zero cross-loop bleed.
- **Working tree:** `/home/ronen/develop/.worktrees/agent-harness/f-173` (branch `f-173`) — run every read/write shell command with `workdir` set to `/home/ronen/develop/.worktrees/agent-harness/f-173` (or `git -C` for git). Verify `git rev-parse --show-toplevel` and `git branch --show-current` before the first edit and confirm both match.
- **Owned files:**
  - `services/board/src/components/console/ConsoleShell.tsx`
  - `services/board/src/components/console/primitives.tsx`
  - `services/board/src/components/console/strings.ts`
  - `services/board/src/app/console/console.css`
  - `services/board/src/components/console/agent-loop/useAgentLoop.ts` (new)
  - `services/board/src/components/console/agent-loop/AgentLoopPanel.tsx`
  - `services/board/src/components/console/agent-loop/OriginBadge.tsx` (new)
  - `services/board/src/components/console/agent-loop/labels.ts`
  - `services/board/src/components/console/agent-loop/types.ts`
  - `services/board/src/components/console/agent-loop/AttentionList.tsx`
  - `services/board/src/components/console/agent-loop/TimelineQueueCards.tsx`
  - `services/board/src/components/console/agent-loop/DevLoopWorkspace.tsx` (new)
  - `services/board/src/components/console/agent-loop/DevCommandBar.tsx` (new)
  - `services/board/src/components/console/agent-loop/IntakeRail.tsx` (new)
  - `services/board/src/components/console/agent-loop/DevPipelineBoard.tsx` (new)
  - `services/board/src/components/console/agent-loop/FeatureInspectorDrawer.tsx` (new)
  - `services/board/src/components/console/agent-loop/OperationsDock.tsx` (new)
  - `services/board/src/components/console/agent-loop/HealLoopWorkspace.tsx` (new)
  - `services/board/src/components/console/agent-loop/HealCommandBar.tsx` (new)
  - `services/board/src/components/console/agent-loop/SourceFreshnessStrip.tsx` (new)
  - `services/board/src/components/console/agent-loop/HealHandoffQueue.tsx` (new)
  - `services/board/src/components/console/agent-loop/HealBoard.tsx` (new)
  - `services/board/src/components/console/agent-loop/HealDetailDrawer.tsx` (new)
  - `services/board/src/components/console/agent-loop/HealScorecard.tsx` (new)
  - Superseded deletions listed in §4 Legacy pruning.
- **Read-only files:** services/board/src/lib, services/board/src/app/api, services/board/console-src, `.agents/memory/**`, `.agents/rules/**`, `.agents/skills/**`.
- **Shared contracts:**
  - `owns`: UI component tree under services/board/src/components/console, `Drawer` primitive, `console.css` tokens and classes, `S` string catalog.
  - `consumes`: `AgentLoopResponse`, `FactoryItem`, `HealView`, `HealItemView`, `FeatureArtifactsResponse`, `RunnerLogResponse` (from Slice A), and `formatDateTime`, `formatElapsed`, `formatCostAmount` (`services/board/src/lib/console-format.ts`).
- **Done =** `cd services/board && npm run lint && npm run build` exits 0 with zero TypeScript errors, zero `\bany\b` additions, zero external UI packages added, and zero files exceeding 1000 lines.
- **Dependencies:** Entry 1 (Slice A).

### Entry 3 — QA Plan: Coverage Map & Test-Design Audit
- **persona → model:** `qa-architect → reasoning (opencode-go/deepseek-v4-pro#high / agy: pro)`
- **Objective:** Inspect the full F-173 diff against origin/main and author `.agents/qa-plans/F-173.md` covering every changed code path, API security invariant, cross-view flow variant, and T1–T10 test-design checks so `test:qa-plan` and `qa-runner` have an exact verification contract.
- **Working tree:** `/home/ronen/develop/.worktrees/agent-harness/f-173` (branch `f-173`) — run every read/write shell command with `workdir` set to `/home/ronen/develop/.worktrees/agent-harness/f-173` (or `git -C` for git). Verify `git rev-parse --show-toplevel` and `git branch --show-current` before the first edit and confirm both match.
- **Owned files:** `.agents/qa-plans/F-173.md`
- **Read-only files:** All services/board, scripts, and `.agents/features/f-173-console-redesign/plan.md`.
- **Shared contracts:** `owns` `.agents/qa-plans/F-173.md`; `consumes` Slice A + Slice B diff and `.agents/memory/flow-map.md`.
- **Done =** `.agents/qa-plans/F-173.md` carries `## Coverage map`, `## Parallel-surface & variant audit` (addressing `board`, `dev`, `heal`, `testing`, `?view=loop` alias, and deployed-limitation variant), `## Test budget`, `## Oracle & owner`, and `## Test-design self-check` (T1–T10), with zero uncovered changed code paths (`bash: deny` — hand off `npm run test:qa-plan` to `qa-runner`).
- **Dependencies:** Entry 1 (Slice A) and Entry 2 (Slice B).

### Entry 4 — Docs: Changelog Entry
- **persona → model:** `docs → content (opencode-go/gpt-6-luna#low / agy: flash)`
- **Objective:** Record the shipped F-173 console redesign entry in `CHANGELOG.md` so `test:docs` changelog completeness passes without placeholder or link errors.
- **Working tree:** `/home/ronen/develop/.worktrees/agent-harness/f-173` (branch `f-173`) — run every read/write shell command with `workdir` set to `/home/ronen/develop/.worktrees/agent-harness/f-173` (or `git -C` for git). Verify `git rev-parse --show-toplevel` and `git branch --show-current` before the first edit and confirm both match.
- **Owned files:** `CHANGELOG.md`
- **Read-only files:** All code files under services/board, `.agents/memory/**`, `.agents/qa-plans/**`.
- **Shared contracts:** `owns` `CHANGELOG.md` F-173 entry; `consumes` Slice A and B delivered behavior summary.
- **Done =** `CHANGELOG.md` contains a concise F-173 user-value note without placeholders (`test:docs` checks pass when run by `qa-runner`).
- **Dependencies:** Entry 1 (Slice A) and Entry 2 (Slice B).

### Entry 5 — Slice C: Full Verification, Build & Evidence Execution
- **persona → model:** `qa-runner → content (opencode-go/gpt-6-luna#low / agy: flash)`
- **Objective:** Execute the services/board lint, test, and build suite and root harness gates (`test:quick`, `test:qa-plan`, `test:wiring`, `test:quality`, `test:docs`, `test:product`, and `gates --phase=pre-push`), writing complete command outputs and sha256 to `.agents/qa-runs/F-173/evidence.txt`.
- **Working tree:** `/home/ronen/develop/.worktrees/agent-harness/f-173` (branch `f-173`) — run every read/write shell command with `workdir` set to `/home/ronen/develop/.worktrees/agent-harness/f-173` (or `git -C` for git). Verify `git rev-parse --show-toplevel` and `git branch --show-current` before the first edit and confirm both match.
- **Owned files:** `.agents/qa-runs/F-173/evidence.txt`
- **Read-only files:** All services/board files, `CHANGELOG.md`, `.agents/qa-plans/F-173.md`, `.agents/features/**`.
- **Shared contracts:** `consumes` `.agents/qa-plans/F-173.md` coverage checklist and services/board/package.json + root package.json scripts.
- **Done =** `cd services/board && npm run lint && npm test && npm run build` exits 0; root `npm run test:quick`, `npm run test:qa-plan`, `npm run test:wiring`, `npm run test:quality`, `npm run test:docs`, `npm run test:product`, and `node scripts/qa/run-gates.js --phase=pre-push` all exit 0; evidence file and sha256 recorded.
- **Dependencies:** Entry 3 (QA Plan) and Entry 4 (Docs).

## Parallel batches

- **Batch 0 (optional pre-step / parallel with Slice A):** Orchestrator dispatches `product-manager` (`gpt-6-luna#high` / `agy: flash`) to fill `.agents/features/f-173-console-redesign/intent.md` (disjoint from services/board).
- **Batch 1 (serial — contract owner):** Entry 1 (Slice A backend & APIs + unit tests).
- **Batch 2 (serial — UI consumer):** Entry 2 (Slice B frontend workspaces, drawers, CSS & legacy pruning).
- **Batch 3 (parallel — disjoint artifacts):** Entry 3 (`qa-architect` -> `.agents/qa-plans/F-173.md`) || Entry 4 (`docs` -> `CHANGELOG.md`).
- **Batch 4 (serial — verification):** Entry 5 (`qa-runner` -> `.agents/qa-runs/F-173/evidence.txt`).

## Orchestrator-only work

1. Run `node scripts/orient.js` and `git status` in `/home/ronen/develop/.worktrees/agent-harness/f-173` before dispatching and between batches.
2. Execute `npm run finalize -- --feature F-173` in the worktree (archives board row after CI green, fast-forward lands on `main`).
3. After landing on `main`, rebuild and restart the local board service on `:3021` (`bash scripts/board-service.sh rebuild` in the main checkout) and run a live HTTP and UI smoke check on port `3021` (`/console?view=dev`, `?view=heal`, `?view=loop`, `GET /api/console/agent-loop`, `GET /api/console/agent-loop/artifacts?feature=F-173`, and `GET /api/console/agent-loop/runner-log?lines=50`) so stale Next.js static chunks are impossible.
4. Record `.agents/handoffs/F-173.md` dispatch log and session metadata (`session`, `model`, `work_type`, `outcome`, `termination_reason`).

## Fan-out review

The plan uses **5 dispatches** (threshold 5–7 requires decomposition justification per `.agents/memory/orchestration.md`):
- **Entry 1 (Slice A)** owns all server, API, and view-model TypeScript contracts and hermetic node tests (`services/board/src/lib/**`, `services/board/src/app/api/**`, `services/board/src/app/console/page.tsx`) — single owner of backend data shapes.
- **Entry 2 (Slice B)** owns all React UI components, CSS, strings, and dead-component pruning (`services/board/src/components/console/**`, `services/board/src/app/console/console.css`) — strictly serialized after Slice A with zero file overlap.
- **Entry 3 (`qa-architect`)** owns `.agents/qa-plans/F-173.md` and T1–T10 coverage audit (`bash: deny` independent reviewer).
- **Entry 4 (`docs`)** owns `CHANGELOG.md` only (`bash: deny` cheap `gpt-6-luna#low` writer, disjoint from Entry 3 and parallelized in Batch 3).
- **Entry 5 (`qa-runner`)** owns tier, build, and gate execution plus `.agents/qa-runs/F-173/evidence.txt` (cannot be merged into `qa-architect` because `qa-architect` is `bash: deny`).
Each entry has a distinct deliverable, disjoint owned files, and non-redundant contract and permission boundaries; splitting UI into sub-slices would introduce shared `console.css`, `strings.ts`, and `useAgentLoop.ts` merge conflicts, so Slice B stays unified.

## Risk flags

1. **Unfilled `intent.md` stub:** `.agents/features/f-173-console-redesign/intent.md` currently contains scaffold placeholder parentheses; `check-product.js` passes structurally because `_TODO:` is absent, but the orchestrator should dispatch `product-manager` (Batch 0) to capture formal acceptance criteria before finalizing.
2. **`agy` persona write-ACL path mismatch on services/board:** .opencode/agents/frontend-engineer.md declares `Writes: app/**, components/**, pages/**`, whereas this repo hosts the board app under services/board/src. Under `agy` (`isAgy` mode in dispatch-persona.js via `feature_pipeline.py` / `persona_dispatch.py`), `canEditPath` will reject `services/board/src/**` for `frontend-engineer` unless the orchestrator dispatches Slices A and B via `invoke_subagent` (`TypeName: "self"`, `Model: "inherit"`) in the worktree (or executes inside a persona whose `Writes:` includes `services/board/**`).
3. **LibraryOS `?view=loop` backwards compatibility & `console-handoff.test.ts`:** Existing `console-handoff.test.ts` explicitly asserts that valid handoff without `?view=` and invalid `?view=` redirect to `?view=loop`. Keeping `"loop"` in `console-handoff.ts` `VIEWS` and default redirect, while normalizing `"loop"` -> `"dev"` in `services/board/src/app/console/page.tsx` and whitelisting `"dev"` and `"heal"` in `console-handoff.ts`, preserves 100% existing behavior and tests while enabling direct `/console/handoff?view=dev` and `?view=heal` deep links.
4. **Live `:3021` Next.js chunk invalidation:** Running `next build` while `agent-board.service` serves an older build causes HTTP 500 on hashed CSS and JS chunks (F-169 lesson). Slice C build checks in the worktree are isolated to the worktree's own `.next` build dir, and post-finalize on `main` must finish with `bash scripts/board-service.sh rebuild`.
5. **Flow-map scope:** `.agents/memory/flow-map.md` registers `return` and `feedback` (scripts/feedback.js CLI pipeline). F-173 is read-only over `.agents/feedback.json` and `.agents/qa-runs/heal/` artifacts and modifies only services/board (excluding services/board/console-src, which is ignored by `tsconfig.json`).
