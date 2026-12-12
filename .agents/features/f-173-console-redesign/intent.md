# F-173 — Redesign Software Factory console UI with separated Dev Loop & Heal Loop workspaces

status: approved

## Actor(s)

- **Project operator** — developer using the local Harness Console (`/console`) across connected projects (e.g. `agent-harness`, `LibraryOS`) to supervise autonomous feature delivery (**Dev loop**), triage automated self-healing and nightly/feedback regressions (**Heal loop**), inspect feature artifacts and runner logs without leaving the browser, and intervene in one click when plans, retries, or safety guards require human judgment.
- **External handoff visitor** — operator arriving from another surface (such as LibraryOS superadmin links or saved bookmarks) via `/console?view=loop` or `/console/handoff?token=...&view=loop`, who expects the link to land seamlessly in the Dev loop workspace without 404s or broken state.

## Need

Today's Software Factory console (`AgentLoopPanel`) nests **Dev loop** and **Heal loop** as sub-tabs inside a single `loop` view beneath a shared Dev-centric `RunBanner` and a mashed global `VerdictCard`. That creates cross-loop bleed (Dev runner status and pause banners hang over Heal views), spreads Dev operational context across five redundant cards (`RunBanner`, `VerdictCard`, `RunActions`, `OrchestratorCard`, `BudgetCard`) plus a cramped 3-column station grid where a large Intake backlog distorts active stations, offers no way to inspect a feature's artifacts (`intent.md`, `scope.md`, `diagnosis.md`, `plan.md`, QA plan, handoff), live `.serve/orchestrator/runner.log` output, or live `.serve/*.pid` capacity/locks without opening a terminal, and hides Heal source freshness, HHI/SLO scorecards, kill-switch control, and live Dev-station progress on handed-off fixes.

## Outcome

The operator opens `/console` and sees four crisp, first-class top-level views in `ConsoleShell` — **Board**, **Testing**, **Dev loop** (`?view=dev`, with `?view=loop` preserved as a backwards-compatible alias), and **Heal loop** (`?view=heal`) — rendered in a clean "Mission Control" light palette with automatic `prefers-color-scheme: dark` support. Each loop owns its own compact 1-row Command Bar with zero cross-loop bleed:

1. **Dev Loop ("Mission Control")**: A 1-row Command Bar (`Start runner`, `Pause/Resume`, `Preview run`, `Runner log` toggle, runtime/budget chip, refresh), a conditional Actionable Attention Strip (`Approve plan`, `Retry`, stale lander lock warning, pause reason), a searchable/filterable **Intake Rail** (`All | Heal fixes | Feedback | Board`) separated from a horizontal **5-Station Pipeline** (`Design → Implement → Verify → Land → Deploy`) with rich station cards, a **Slide-Over Feature Inspector Drawer** (lifecycle stepper, transition history, readable artifacts viewer, workspace/git metadata, quick actions), and a compact tabbed **Bottom Operations Dock** (`Timeline` · `Runner log` · `Capacity & health`).
2. **Heal Loop (Dedicated Workspace)**: A 1-row Command Bar + **Safety Guards** strip (policy mode badge `observe`/`assist`/`auto`/`off`, kill-switch toggle, breaker/red-main/error-budget indicators, refresh), a 6-pill **Source Freshness Strip** (`nightly`, `gate`, `doctor`, `drift`, `ci`, `uat`), a **Dev-Loop Handoff Queue** with 1-click "Send to Dev loop" and live Dev-station badges with jump links into Dev Loop, a 4-column **Fix Items Board** (`Classified` · `In repair` · `Blocked` · `Closed`) paired with a **Slide-Over Heal Detail Drawer**, an **HHI/SLO Scorecard**, and a **Heal/Nightly Timeline**.

## Acceptance criteria

- Top-level navigation in `ConsoleShell` exposes four distinct views: **Board** (`?view=board`), **Testing** (`?view=testing`), **Dev loop** (`?view=dev`), and **Heal loop** (`?view=heal`), while `?view=loop` (and `/console/handoff?...&view=loop`) maps cleanly to **Dev loop** so existing bookmarks and LibraryOS external handoff links continue working unchanged.
- **Zero cross-loop bleed**: Dev loop renders its own 1-row Command Bar (autonomy/runner status, runtime & budget chip, `Start runner`, `Pause`/`Resume`, `Preview run`, `Runner log` toggle, refresh) and Heal loop renders its own 1-row Command Bar (policy mode badge `observe`/`assist`/`auto`/`off`, safety guard pills, interactive kill-switch toggle, refresh); the shared `RunBanner` and global `VerdictCard` are removed.
- **Dev Loop Intake Rail & 5-Station Pipeline**: Intake items reside in a dedicated, independently scrollable **Intake Rail** with search and origin filter tabs (`All | Heal fixes | Feedback | Board`) so large backlogs never stretch or distort active pipeline columns; the pipeline displays `Design → Implement → Verify → Land → Deploy` horizontally (responsive on narrow viewports) with rich cards showing feature ID/title, origin badge + linked heal ID, Design step dots (`intent · scope · plan · qa`), retry badge (`attempts/retryBudget`), worker/runtime, elapsed time, hold reason, and a single primary quick action.
- **Dev Loop Attention Strip**: Appears above the pipeline *only* when actionable items or system halts exist, surfacing 1-click `Approve plan`, `Retry`, stale lander lock warning, and pause reason without cluttering healthy idle states.
- **Dev Loop Feature Inspector Drawer**: Clicking any Intake card or Pipeline station card opens an accessible slide-over drawer (`Escape` closes, focus traps/returns cleanly, keyboard operable) containing a lifecycle stepper, full transition history, an **Artifacts viewer** (checklist + readable inline rendering of `intent.md`, `scope.md`, `diagnosis.md`, `plan.md`, QA plan, and handoff), workspace details (branch, worktree path, owned globs, dependencies, gate status, commit SHA), and quick actions (`Take`, `Approve plan`, `Retry`, `Open on Board`).
- **Dev Loop Bottom Operations Dock**: Consolidates operational telemetry into three tabs — `Timeline` (Dev/runner events), `Runner log` (live-tailed `.serve/orchestrator/runner.log` output with toggleable auto-tail from Command Bar), and `Capacity & health` (lander lock holder, live `.serve/*.pid` processes, AIMD window, and 7-day throughput/cycle/retry/cost metrics) — replacing the five redundant summary cards (`RunBanner`, `VerdictCard`, `RunActions`, `OrchestratorCard`, `BudgetCard`).
- **Heal Loop Workspace**: Displays the Command Bar + Safety Guards (policy mode badge, kill switch toggle, breaker, red-main, error-budget freeze, consecutive failures), the 6-pill Source Freshness Strip (`nightly`, `gate`, `doctor`, `drift`, `ci`, `uat` with age/status), the Dev-Loop Handoff Queue (severity, occurrences, error snippet, linked board ID, 1-click "Send to Dev loop", plus live Dev station badges + jump-to-Dev-loop link for fixes already active in Dev Loop), the 4-stage Fix Items Board (`Classified` · `In repair` · `Blocked` · `Closed`), a Slide-Over Heal Detail Drawer (error line, repro test, playbook, attempt history, board row link, jump/send to Dev loop), the HHI/SLO scorecard, and the Heal/Nightly timeline.
- **Mission Control Theme & 5 UI States**: Built solely with `console.css` tokens and local React primitives (zero Tailwind/shadcn dependencies), supporting crisp Mission Control light mode and full `prefers-color-scheme: dark` parity, RTL-safe logical CSS properties, and explicit ideal, empty, loading, error, and partial states across both Dev Loop and Heal Loop.

## Boundaries

- **In scope**:
  - `services/board/src/app/console/**` (`page.tsx`, `console.css`, handoff view mapping)
  - `services/board/src/components/console/**` (`ConsoleShell.tsx`, `strings.ts`, primitives/drawer, redesigned Dev Loop & Heal Loop components)
  - `services/board/src/app/api/console/**` and `services/board/src/lib/**` (supporting view-models and read/action routes for runner log tailing, feature artifact inspection, live `.serve/*.pid` + AIMD capacity telemetry, heal source freshness + HHI/SLO metrics, and heal kill-switch/handoff linkage)
  - F-173 feature/QA/handoff documentation and `CHANGELOG.md`
- **Out of scope**:
  - Modifying the SQLite board database schema or `scripts/backlog.js` core board semantics
  - Modifying `TestingHealthPanel` or `DevelopmentPanel` (Board) business logic beyond top-level `ConsoleShell` navigation and jump-to-feature integration
  - Editing files in `/home/ronen/develop/agent-harness` (all work stays inside the `f-173` worktree)
  - Rewriting `scripts/orchestrator.js` or `scripts/heal.js` core state machines (read/control only via existing/thin console adapters)

## Open questions

- None.

---

## Product & UX Design Specification

### 1. Feature Overview & Actor Goals

| Actor | Primary Goal | Current Friction | Target Mission Control Experience |
|---|---|---|---|
| **Project operator (Dev supervision)** | Spot what is running, unblock waiting approvals/retries, inspect artifacts/logs, and monitor capacity at a glance | 5 stacked status cards push the pipeline down; Intake queue stretches columns; must leave browser to read `plan.md` or `runner.log` | 1-row Command Bar + conditional Attention Strip + Intake Rail beside horizontal 5-Station Pipeline + Slide-Over Inspector + Tabbed Operations Dock |
| **Project operator (Heal triage)** | Verify heal sources are fresh, hand off ready product fixes to Dev, inspect blocked/escalated failures, and toggle kill-switch safely | Heal shares Dev's `RunBanner`/`VerdictCard`; no source freshness strip, no HHI/SLO scorecard, no kill-switch UI, no live Dev-station link on handed-off fixes | Dedicated **Heal loop** workspace with policy/guards Command Bar, 6-pill freshness strip, Handoff Queue with live Dev station jump links, 4-stage board + Drawer, and HHI/SLO scorecard |
| **External handoff visitor** | Open `/console?view=loop` from LibraryOS or bookmarks and land immediately on active factory work | Risk of broken URLs if `loop` is removed during view split | `?view=loop` aliases seamlessly to `dev` in `ConsoleShell` / `console/page.tsx` |

### 2. Real-World Physical Journey & Walkthrough

1. **Entering the Console**: Operator clicks a LibraryOS handoff link (`/console?view=loop`) or opens `/console?view=dev`. `ConsoleShell` selects **Dev loop** in the top navigation bar (alongside **Board**, **Testing**, **Heal loop**) and loads the Dev snapshot cleanly without any Heal status banner interfering.
2. **Scanning Dev Loop**: Operator's eye hits the 1-row Command Bar first (runner state: running/idle/paused, budget/runtime chip, `Start runner`, `Pause`/`Resume`, `Preview run`, `Runner log` quick toggle, `Refresh`). If nothing needs human intervention, the Attention Strip stays hidden and the operator immediately sees the **Intake Rail** on the left and the horizontal **5-Station Pipeline** (`Design → Implement → Verify → Land → Deploy`) on the right.
3. **Unblocking & Inspecting a Feature**: If a feature is waiting for plan approval, the Attention Strip surfaces a 1-click `Approve plan` button right above the pipeline. Clicking any Intake or Pipeline card slides open the **Feature Inspector Drawer** from the inline-end edge (`Escape` closes, focus moves into drawer and restores on close). Operator clicks through the `intent.md`, `plan.md`, or `QA plan` tabs inside the drawer's Artifacts viewer, checks the branch/worktree/owned globs, and clicks `Approve plan` or `Open on Board` without switching terminal windows.
4. **Checking Live Runner Logs & Capacity**: Operator clicks the `Runner log` toggle in the Command Bar (which opens and focuses the `Runner log` tab in the Bottom Operations Dock) to watch live-tailed `.serve/orchestrator/runner.log` lines, or switches to `Capacity & health` to confirm the lander lock holder, live `.serve/*.pid` processes, AIMD concurrency window, and 7-day throughput/cycle/retry/cost.
5. **Switching to Heal Loop**: Operator clicks **Heal loop** in the top navigation (`?view=heal`). The Command Bar updates exclusively to Heal controls (policy mode badge, safety guards, kill-switch toggle, refresh). Below it, the 6-pill Source Freshness Strip confirms whether `nightly`, `gate`, `doctor`, `drift`, `ci`, and `uat` signals are fresh or stale.
6. **Handing Off & Tracking a Heal Fix**: In the **Dev-Loop Handoff Queue**, a verified product regression shows severity, occurrence count, error snippet, and linked board row (`F-xxx`). Operator clicks `Send to Dev loop` (or sees a live `Dev: Implement` station badge if already taken) and can click the station badge to jump directly into the **Dev loop** workspace focused on that feature. Clicking any card in `Classified · In repair · Blocked · Closed` opens the Heal Detail Drawer with error line, repro test, playbook, and attempt history.

### 3. Legacy Pruning Audit Table

| Existing Mechanism / Component | Audit Decision | Rationale |
|---|---|---|
| `?view=loop` URL query param & `/console/handoff` forwarding | `[Keep]` (alias to `dev`) | Preserves external bookmarks and LibraryOS superadmin handoff URLs while exposing `?view=dev` and `?view=heal` as primary views. |
| `RunBanner` (`services/board/src/components/console/agent-loop/RunBanner.tsx`) | `[Prune]` | Shared cross-loop banner caused Dev runner/queue bleed into Heal loop and duplicated `RunActions` + `OrchestratorCard`. Replaced by loop-specific 1-row Command Bars. |
| `VerdictCard` (`services/board/src/components/console/agent-loop/VerdictCard.tsx`) | `[Prune]` | Mashed global Dev+Heal verdict duplicated status shown in the Command Bar and Attention Strip. |
| `RunActions`, `OrchestratorCard`, `BudgetCard` | `[Prune]` (consolidate) | Three separate stacked cards fragmented top-of-page focus. Folded into the compact Dev Command Bar (actions + runtime/budget chip) and Bottom Operations Dock (`Capacity & health`). |
| `FactoryHealthCard`, `LanesSection`, `TimelineQueueCards` | `[Modify]` | Consolidated into the tabbed **Bottom Operations Dock** (`Timeline` · `Runner log` · `Capacity & health`) in Dev Loop and dedicated **HHI/SLO Scorecard + Heal/Nightly Timeline** in Heal Loop. |
| `FactorySection` 3-col grid with Intake mixed among stations | `[Modify]` | Separate searchable/filterable **Intake Rail** (`All | Heal fixes | Feedback | Board`) from a horizontal **5-Station Pipeline** (`Design → Implement → Verify → Land → Deploy`) so intake volume never stretches active stations. |
| `FactoryStationCard` / `IntakeStationCard` | `[Modify]` | Enrich with Design step dots (`intent · scope · plan · qa`), retry badge (`attempts/retryBudget`), origin + linked heal ID, hold reason, and click-to-open **Feature Inspector Drawer**. |
| `HealSection` sub-tab inside `AgentLoopPanel` | `[Modify]` (elevate) | Promoted to a top-level **Heal loop** view in `ConsoleShell` with dedicated Command Bar, kill-switch toggle, 6-pill Source Freshness Strip, live Dev-station badges on Handoff Queue, Detail Drawer, and HHI/SLO scorecard. |
| `FeedbackControls` | `[Keep]` (scoped to Heal/Ops) | Keep feedback kill/unkill controls integrated cleanly with Heal safety controls without destructive styling bugs on unkill. |
| `agent-loop-origin.ts` canonical origin derivation | `[Keep]` | Single shared client/server origin + heal-ID derivation stays intact for both Intake Rail filters and Heal-to-Dev lineage. |

### 4. User Journey Flow

```mermaid
flowchart TD
    Entry(["Open /console (?view=dev | ?view=heal | ?view=loop)"]) --> Route{Which view?}
    Route -->|"?view=loop or ?view=dev"| DevView["Dev Loop Workspace"]
    Route -->|"?view=heal"| HealView["Heal Loop Workspace"]

    DevView --> DevLoad{Snapshot loaded?}
    DevLoad -->|Loading| DevSkel["Dev Skeleton (Command Bar + Rail + 5 Stations)"]
    DevLoad -->|Error| DevErr["Error Card + Retry CTA"]
    DevLoad -->|OK| DevReady["Render Command Bar + Attention Strip (if needed) + Intake Rail + 5-Station Pipeline + Ops Dock"]

    DevReady -->|"Click Intake/Station Card"| DevDrawer["Slide-Over Feature Inspector Drawer"]
    DevDrawer -->|"View intent/scope/diagnosis/plan/qa/handoff"| DevArtifact["Readable Artifacts Tab"]
    DevDrawer -->|"Take / Approve / Retry / Open on Board"| DevAction{Mutation succeeds?}
    DevAction -->|Yes| DevRefresh["Toast + Refresh Dev Snapshot"]
    DevAction -->|No| DevActionErr["Toast Error + Keep Drawer Open"]
    DevReady -->|"Click Runner log in Command Bar"| RunnerTab["Focus Runner log tab in Bottom Ops Dock"]

    HealView --> HealLoad{Heal snapshot loaded?}
    HealLoad -->|Loading| HealSkel["Heal Skeleton (Guards + Freshness + Board)"]
    HealLoad -->|Error| HealErr["Error Card + Retry CTA"]
    HealLoad -->|OK| HealReady["Render Heal Command Bar + 6 Freshness Pills + Handoff Queue + 4-Stage Board + HHI/SLO"]

    HealReady -->|"Toggle Kill Switch"| KillConfirm["Update Heal Kill Switch + Refresh"]
    HealReady -->|"Click Send to Dev loop"| SendDev["Enqueues/Takes board row into Dev Loop + Updates live badge"]
    HealReady -->|"Click Live Dev Station Badge"| JumpDev["Switch to Dev Loop & Open Feature Inspector"]
    HealReady -->|"Click Fix Item Card"| HealDrawer["Slide-Over Heal Detail Drawer (Error, Repro, Playbook, Attempts)"]
```

### 5. State Matrix

#### Dev Loop State Matrix

| State / Condition | User View | Available Actions |
|---|---|---|
| `localArtifactsAvailable === false` | Info alert explaining local factory artifacts are unavailable on this host; Intake/Pipeline hidden cleanly | Switch to Board/Testing, Refresh |
| `runner.status === "running"` & active station jobs | Command Bar shows live running dot, worker/runtime & budget chip; active cards show elapsed time & worker; `Runner log` streams lines | `Pause`, `Preview run`, `Runner log` toggle, `Refresh`, Inspect any card |
| `orchestrator.paused === true` | Command Bar shows paused state + `Resume` CTA; Attention Strip shows pause reason prominently | `Resume`, Inspect stalled/queued cards, Inspect `Runner log` |
| `attention` non-empty (`approval_required`, `failed`, `quarantined`, `lander_stale`) | Conditional Attention Strip renders above pipeline with severity styling & per-item action | 1-click `Approve plan`, `Retry`, Inspect item in Drawer, Inspect `Capacity & health` for stale lock |
| Intake has rows (`All`, `Heal fixes`, `Feedback`, `Board`) | Intake Rail displays filter chips with counts, search input, and scrollable compact cards | Filter by origin, search by ID/title, `Take into Dev loop`, Open Inspector Drawer |
| Station has `design` phase items | Card displays 4 Design step dots (`intent · scope · plan · qa`) reflecting artifact completion | Open Inspector Drawer to read authored artifacts, `Approve plan` when ready |
| Card has `attempts > 0` or hold reason | Card displays `attempts/retryBudget` badge and concise hold/wait reason | Open Inspector Drawer for full transition history, `Retry` if failed |
| Inspector Drawer open on a feature | Slide-over panel shows lifecycle stepper, transition history, readable artifact tabs (or missing-artifact notice), git/worktree/glob metadata | Switch artifact tabs, `Take` / `Approve plan` / `Retry`, `Open on Board`, `Escape` / close button |
| Bottom Dock tab = `Runner log` | Displays live-tailed lines from `.serve/orchestrator/runner.log` (or explicit empty/missing log message) | Toggle auto-tail, manual refresh, collapse/switch dock tab |
| Bottom Dock tab = `Capacity & health` | Shows lander lock holder & age, live `.serve/*.pid` list, AIMD window size, and 7-day throughput/cycle/retry/cost (`—` when unavailable, never fake `0`) | Inspect stale lock details, switch dock tab |

#### Heal Loop State Matrix

| State / Condition | User View | Available Actions |
|---|---|---|
| `heal.available === false` | Dedicated Heal unavailable card explaining heal ledger/artifacts are not initialized yet | Run heal / Refresh, inspect Board |
| Policy mode (`observe` / `assist` / `auto` / `off`) | Command Bar displays semantic mode badge alongside active safety guard pills | Toggle kill switch, Refresh |
| `heal.killSwitch === true` or `breakerUntil` / `redMain` / `errorBudgetFrozen` | Command Bar highlights tripped guard pills in danger/amber tones; kill-switch toggle reflects active halt | Toggle kill switch off/on, inspect `Blocked` items |
| Source Freshness (`nightly`, `gate`, `doctor`, `drift`, `ci`, `uat`) | 6 compact status pills showing `fresh` / `stale` / `missing` and relative age tooltip/label | Refresh snapshot; click to inspect latest timeline entries |
| Handoff Queue item has `readyForDev === true` and not yet in Dev Loop | Card shows severity, occurrences, truncated error snippet, linked board ID (`F-xxx`), and primary `Send to Dev loop` button | `Send to Dev loop` (takes row into Dev Loop), Open Heal Drawer, Open on Board |
| Handoff Queue item already active in Dev Loop | Card displays live Dev station badge (e.g., `Dev: Verify · running`) instead of a duplicate Take button | Click Dev station badge to jump directly into Dev Loop (`?view=dev` + focus/inspect), Open Heal Drawer |
| Fix Items Board (`classified`, `attempting`, `blocked`, `closed`) | 4 bounded-height columns; `Closed` capped with overflow count; cards show severity, state badge (`verified`, `quarantined`, `escalated`, `reverted`), attempts, playbook | Click any card to open Heal Detail Drawer; jump to Board or Dev Loop |
| Heal Detail Drawer open | Displays full error line, repro test path/command, linked playbook, attempt history list, linked board row, and Dev Loop status | `Send to Dev loop` / `Jump to Dev loop`, `Open on Board`, `Escape` / close button |

### 6. The 5 UI States Analysis

#### Dev Loop 5 UI States
1. **Ideal State**: Command Bar shows active runner status, budget/runtime chip, and action buttons; Attention Strip (when items await approval/retry) sits cleanly above the split workspace; Intake Rail shows searchable/filterable board/heal/feedback items; 5-Station Pipeline (`Design → Implement → Verify → Land → Deploy`) displays rich cards with Design step dots, retry counters, and elapsed times; Bottom Operations Dock shows `Timeline` / `Runner log` / `Capacity & health`.
2. **Empty State**:
   - *Factory idle (no intake rows, no active pipeline jobs)*: Renders a calm Mission Control empty card inside the workspace with an icon, clear explanation ("No features queued or running in the Dev loop"), and CTAs to **Preview run** or **Open Board** to queue a feature.
   - *Empty Intake filter / search*: Inline empty state inside the Intake Rail ("No items match `<query/filter>`") with a 1-click **Clear filters** CTA.
   - *Empty Station column*: Compact dashed slot ("Idle") so the 5-station horizontal alignment stays rigid without collapsing columns.
   - *Empty Runner log / Timeline*: Explicit informational message ("No runner log entries yet — start or preview a run to stream output") with a **Start runner** / **Preview run** CTA when gated-in.
3. **Loading State**: Contextual skeleton layout mirroring the Command Bar, Intake Rail cards, 5 horizontal station column placeholders, and Bottom Dock tabs — never a blank white screen or unstyled flash. Background polling updates silently without replacing mounted UI with skeletons.
4. **Error State**:
   - *Initial load failure*: Full-panel non-intrusive error card with error details and a single-click **Retry** button.
   - *Background poll / mutation failure*: Preserves last-known good pipeline state, shows a dismissible inline alert banner with **Retry**, and triggers an error toast on failed actions without closing an open Inspector Drawer.
5. **Partial State**:
   - *Missing optional telemetry* (e.g., no `runner.log`, unavailable 7-day cost, missing individual artifact file like `diagnosis.md` on a feature feature-row): Displays `"Unavailable"` / `"Not authored"` badges or `—` rather than crashing or fabricating `0`; single-station or single-item pipelines render cleanly without stretching columns.

#### Heal Loop 5 UI States
1. **Ideal State**: Command Bar displays active policy mode badge, green/clear guard status, kill-switch toggle, and refresh; all 6 Source Freshness pills show age and status; Dev-Loop Handoff Queue lists ready fixes (and live Dev-station jump badges for in-flight fixes); 4-column Fix Items Board (`Classified`, `In repair`, `Blocked`, `Closed`) + HHI/SLO Scorecard + Heal/Nightly Timeline are populated.
2. **Empty State**:
   - *Heal uninitialized (`heal.available === false`)*: Clean empty card explaining heal ledger is not initialized yet with a **Refresh** CTA and link to **Testing** / **Board**.
   - *Zero open/historical fix items*: Displays the healthy Command Bar, Freshness Strip, and HHI/SLO scorecard with a calm zero-issues state ("No heal items recorded — all monitored signals are clean") and a **View Testing health** CTA.
   - *Empty Handoff Queue or empty Fix column*: Handoff Queue collapses cleanly or shows "No fixes awaiting Dev handoff"; empty board columns show a minimal `"None"` placeholder keeping column structure intact.
3. **Loading State**: Contextual skeleton mirroring the Heal Command Bar, 6 freshness pill placeholders, 4-column Fix Items Board skeleton, and scorecard skeleton.
4. **Error State**: Initial load failure renders a clear error card with a 1-click **Retry** button; failed kill-switch toggle or `Send to Dev loop` action shows an error toast and keeps UI consistent without partial optimistic corruption.
5. **Partial State**:
   - *Partial sources* (e.g., `nightly` and `gate` present while `ci` or `uat` have never run): Missing sources render as `Missing` / `Not run` pills alongside populated ones without failing the strip.
   - *Missing HHI/SLO report or partial item metadata* (e.g., missing `playbook` or `reproTest`): Scorecard gracefully shows `—` for missing metrics and Drawer omits or marks unrecorded sections cleanly.

### 7. UI/UX "Wow" Enhancements

- **Mission Control Visual Craft (`console.css` + Dark Mode)**: High-contrast light surface hierarchy (`--c-bg`, `--c-surface`, `--c-muted-bg`, crisp 1px borders, tabular numbers for counts/elapsed times/costs) paired with full `@media (prefers-color-scheme: dark)` token overrides — implemented purely with local CSS variables and React primitives (zero Tailwind/shadcn).
- **Accessible Slide-Over Drawers**: Both Dev Feature Inspector and Heal Detail Drawer use smooth CSS slide-in transitions, `role="dialog"` / `aria-modal="true"`, `Escape`-key dismissal, backdrop click dismissal, and focus restoration to the triggering card.
- **Direct Heal ↔ Dev Lineage Loop**: Clicking a live `Dev: Implement` station badge on a Heal item jumps straight to `?view=dev` and opens that feature's Inspector Drawer, turning cross-loop handoff from two disconnected pages into a single click.
- **Progressive Disclosure by Default**: Top-level pipeline cards stay scannable (title, origin, 4 design dots, retry ratio, elapsed time, 1 primary CTA); full markdown artifacts, transition logs, git worktree/globs, and live `.serve/orchestrator/runner.log` tails live inside the Drawer and Bottom Operations Dock rather than bloating the main canvas.
