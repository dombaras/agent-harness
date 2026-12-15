# Changelog

## 0.9.32 — 2026-12-15

- F-371: fixes orchestrator preflight sync when a worktree has uncommitted feature-doc edits that preflight treats as clean: pending working-tree changes are stashed before merge/rebase and restored afterwards, and non-conflict rebase failures are reported as `rebase_failed` with git's error instead of a bogus `rebase_conflict: unknown`. Coverage: new cases in `tests/orchestrator-preflight.test.js` for preserved ignored docs across an ahead-branch rebase and conflicting rebase, plus non-conflict failure classification.

## 0.9.31 — 2026-12-15

- F-186: forwards the two red-CI failures on landed SHA `1385a00`: `test:sources` keeps vendor existence and template/deployed byte-parity checks unconditional, but runs `tools/build-vendor.mjs --check` only when `require.resolve("esbuild", { paths: [root] })` succeeds; `contrib/global-plugins/harness-freshness.ts` calls `publishProbe` before `writeStatus` on both `restart-needed` success paths, preventing the F-045 driver from observing a stale deployed version in `harness-update.json`. Coverage: F-186 cases in `tests/heal-loop-e2e.test.js` (esbuild-absent skip, parity mismatch failure, esbuild-present strict rebuild failure) and `tests/harness-update.test.js` (probe-before-verdict ordering; F-045 oracle unchanged); QA plan `.agents/qa-plans/F-186.md`.
- F-188: closes the remaining F-181 plan-v4 gaps with shared QA-plan, placeholder, and section validation through `artifact-verify-lib`; worker streaming-stall mtime tracking and request print-timeout; orchestrator kill-switch aborts, quota-qualified resume, preflight lease/cwd/worktree validation with bounded repair, richer context packs, unattended environment propagation, outcome routing, brief-task fallback rejection, policy snapshot restoration, and per-job attempt traces with stdout/stderr tails; factory-view rendering for daemon health, assumptions, questions, and approval; and verification of untracked diffs with the T2 scope policy.

## 0.9.30 — 2026-12-15

- F-185: closes the F-181 plan-v4 gaps: workers now run through the streaming worker adapter (`opencode --standalone --format json --auto` / agy stream-json) with the frozen Draft 2020-12 finish schema written and passed via `--json-schema` on the agy production path, `JobBriefSchema`/`PreflightSchema` live in the shared Zod runtime library and validate at the take/preflight boundaries while stored jobs use a tighter additive `StateSchema`, `check-qa-plan` consumes the shared `artifact-verify-lib` placeholder contract, and `test:sources` verifies vendor bundle existence, template/deployed parity and deterministic rebuild through `tools/build-vendor.mjs --check`. Coverage: `tests/runtime-invocation.test.js`, `tests/orchestrator-worker.test.js`, `tests/orchestrator-store.test.js`, `tests/live-proof-references.test.js`, `tests/outcome-oracle.test.js` and `tests/heal-loop-e2e.test.js`; QA plan `.agents/qa-plans/F-185.md`.
- F-183: scopes the context-guard finalization carve-out to a single in-flight `finalize`/`ship` call (new `FINALIZE_IN_FLIGHT_TEXT` + session state cleared on tool return or new turn; generic band text no longer tells finalizing sessions to ignore the cap), adds OpenCode mechanical gating parity with `agy` (`evaluateOpenCodeContextGate` / `isOpenCodeWrapUpToolCall` deny non-wrap-up work at the `new-context`/intervene and `hard` bands while allowing checkpoint, finalize, handoff, read-only recovery, plus scoped finalize start/end state in `context-guard.ts`), clears the agy carve-out when the finalize command returns, writes a durable context-resume mirror under the main checkout's `.serve/context-resume/` (TUI falls back to it and removes it on consume), and bootstraps fresh worktrees with the missing deployed harness files (`.opencode`, `.agents`, `scripts`, config files) so worktree prune/recreate cannot strand plugin load or resume state. Coverage: new F-183 cases in `tests/agent-harness.test.js` plus existing `tests/context-resume.test.js` / `tests/agy-context-guard-delta.test.js`; QA plan `.agents/qa-plans/F-183.md`.
- F-181 follow-up: hardens the corrupt-state backup filename against same-millisecond collisions and pins the preflight test fixture's bare origin to `main`, so `npm test` passes on CI runners whose git default branch is `master`. Coverage: `tests/orchestrator-store.test.js` (same-timestamp backup regression) and `tests/orchestrator-preflight.test.js` (branch setup); QA plan `.agents/qa-plans/F-181.md`.
- F-181: makes unattended orchestrator runs safer and more reliable: a deterministic verifier (`orchestrator-verify.js` with shared `artifact-verify-lib.js`) is the sole readiness oracle (untouched scaffolds, placeholders, out-of-scope diffs, hardcoded T3-floor edits and weakened tests are rejected; malformed agent JSON stays advisory), preflight (`orchestrator-preflight.js`) validates and syncs worktrees with birth-token leases while global freshness hooks stay passive for headless workers, vendored zod v4 + picomatch bundles ship with zero target-repo install, bounded repair/crash recovery/attempt traces/event rotation self-heal recoverable failures, `orchestrator retry` closes the needs_input answer loop, and `orchestrator run --unattended/--daemon` pulls queued T0/T1 work through tier-sized design (`spec`/`diagnose`) to policy-gated auto-land while parking T2/T3 or T3-floor work for approval. Coverage: `tests/orchestrator-*.test.js` incl. `orchestrator-verify`, `orchestrator-preflight`, `orchestrator-factory-e2e`, `orchestrator-eval`; QA plan `.agents/qa-plans/F-181.md`; docs `docs/harness-lifecycle.md`.
- F-180: lets operators load updated harness code in the local production board console without opening a terminal: the Dev loop header's **Restart service** control launches the fixed detached `board-service.sh rebuild` action, and reloads the page only after the service returns; it is unavailable in dev mode and on deployed consoles. Coverage: `services/board/src/lib/console-service.test.ts` (5 restart-path tests) and the F-399 control assertions in `services/board/src/lib/agent-loop.test.ts`; QA plan `.agents/qa-plans/F-180.md`.
- F-177: fixes the Software Factory console's dark-mode readability. The root layout hard-coded `color:#111; background:#fafafa` as inline styles on `<body>`, which outranked the themed `body { color: var(--c-fg) }` rule in `console.css`; with dark surfaces (`#111827`) every inherited-color label rendered near-black on navy. `services/board/src/app/layout.tsx` now leaves body colors to the theme, and `console.css` declares `color-scheme: light dark` so native controls and scrollbars follow the same preference. Coverage: `services/board/src/lib/console-theme.test.ts` asserts the cascade contract and a ≥7:1 dark-mode `--c-fg`/`--c-surface` contrast ratio; QA plan `.agents/qa-plans/F-177.md`.
- F-173: redesigns the Software Factory operator console into separated top-level **Dev loop** (`?view=dev`) and **Heal loop** (`?view=heal`) workspaces in a Mission Control light/dark theme (`prefers-color-scheme: dark`, logical CSS in `services/board/src/app/console/console.css`, native `<dialog>` `Drawer` in `primitives.tsx`) while keeping `?view=loop` mapped to `dev` in `app/console/page.tsx` and `services/board/src/lib/console-handoff.ts` so existing bookmarks and external handoff links keep working. Removes the cross-loop `RunBanner`/`VerdictCard` and superseded v1 cards. **Dev loop** (`DevLoopWorkspace.tsx`) pairs a 1-row `DevCommandBar` and conditional `AttentionList` with a collapsible, searchable `IntakeRail` (`All | Heal fixes | Feedback | Board`) beside the horizontal 5-station `DevPipelineBoard` (`Design → Implement → Verify → Land → Deploy`), a slide-over `FeatureInspectorDrawer` (lifecycle stepper, history, workspace/git metadata, quick actions, and on-demand readable artifacts via `GET /api/console/agent-loop/artifacts`), and a 3-tab `OperationsDock` (`Timeline`, live-tailed `.serve/orchestrator/runner.log` via `GET /api/console/agent-loop/runner-log`, and `Capacity & health` with `landLock`, live `.serve/*.pid` `serves`, `aimd`, and 7-day health). **Heal loop** (`HealLoopWorkspace.tsx`) pairs a 1-row `HealCommandBar` (policy mode `observe`/`assist`/`auto`/`off`, safety guards, kill-switch toggle) with the 6-pill `SourceFreshnessStrip` (`nightly`, `gate`, `doctor`, `drift`, `ci`, `uat`), `HealHandoffQueue` (one-click "Send to Dev loop" and live Dev-station jump badges), 4-column `HealBoard` + `HealDetailDrawer`, and `HealScorecard` (HHI/SLO rows). Server readers (`agent-loop-artifacts.ts`, `agent-loop-log.ts`, `agent-loop-heal.ts`, `agent-loop-factory.ts`, `agent-loop.ts`) enforce `^F-\d+$` validation, `realpathSync` containment, and bounded reads (24 KB per artifact, 128 KB / 1–500 lines log tail). Coverage: `services/board` `tsc --noEmit` clean and 39/39 tests passing across `agent-loop-artifacts.test.ts`, `agent-loop-log.test.ts`, `agent-loop.test.ts`, and `console-handoff.test.ts`.
- `caf3be4` (F-178): repairs the board typecheck that failed CI on `0336558` — drops the unused console view-model exports and strings and pins the behavior with an `agent-loop-view-model.test.ts` assertion.

## 0.9.26 — 2026-12-12

- F-170: enforces a two-stage mechanical context cap in Antigravity CLI (`agy`) so interactive sessions stop cleanly before the 200K long-context cost cliff, and fixes primary/subagent lease leaks that caused 180 `context-resume-skip` events against 0 writes. In `templates/scripts/qa/context-guard-core.js` (+ deployed copy), adds tunable `agyCap` thresholds (`agy_wrap_up_tokens` 160K, `agy_hard_terminate_tokens` 190K, `agy_wrap_up_grace_turns` 4) via `parseThresholds` without altering OpenCode `turns`/`stuck`/`request`/`todo` or `BAND_TEXT`, plus pure wrap-up allowlist, finalization carve-out, kill-switch (`AGENT_AGY_CONTEXT_CAP=0` / `AGENT_AGY_HARD_CAP=0`), and runner-compatible termination message helpers. In `templates/.agents/plugins/agent-harness/hooks/agy-guard.js` (+ deployed copy), Stage 1 (`PreToolUse` past 160K / 100 turns) denies non-wrap-up tools while allowing `checkpoint.js`, `finalize.js`/`ship.js`, `backlog.js` read/archive/prune, `serve.js` stop/prune/reap/list, read-only `git status`/`diff`/`rev-parse`/`log`/`branch`, checklist/notification tools, and `.agents/handoffs/*.md`; Stage 2 (`PreInvocation` past 190K or >4 wrap-up turns while not finalizing) writes a deterministic fallback checkpoint, arms `.agents/context-resume.json`, and returns strict protojson `terminationBehavior: "terminate"` + `errorMessage.userMessage`. Also teaches `readLatestTranscriptTokens` (256KB tail) to detect `/compact` `CHECKPOINT` entries and reset cap/turn state without post-compaction lockout, releases primary `<sid>.json` leases on idle `Stop` while preserving `.state.json`/`.worktree` for multi-turn resumption, and detects `invoke_subagent` children via payload/env/`conversation_summaries.db` (`parent_conversation_id` / `nesting_depth > 0`) so they write child leases and never poison parent `otherLiveLeases`. Documents the tunable cap rows in `templates/.agents/memory/orchestration.md` (+ deployed copy). Coverage: new unit and hook-integration suites in `tests/agy-context-guard-delta.test.js` and `tests/agy-governance.test.js` (36/36 `test:agy`, `test:quick`, `lint`, and `gates --phase=pre-push` green); feature docs `.agents/features/f-170/{intent.md,plan.md}`, QA plan `.agents/qa-plans/F-170.md`.

## 0.9.25 — 2026-12-12

- F-169: fixes the broken Software factory operator console after F-168 and hardens the board service rebuild path. Rebuilding `services/board/` in place while `agent-board.service` stayed alive deleted the running server's `.next/static/chunks/*` hashes (HTTP 500 on console CSS and JS, blank unstyled page); `scripts/board-service.sh` (and `templates/scripts/board-service.sh`) now provides `board-service.sh rebuild` to build and restart the live service cleanly. Also resolves F-168 view-model, lineage, accessibility, and layout defects: extracts browser-safe `services/board/src/lib/agent-loop-origin.ts` so Intake badges and server station items share identical `[heal:<source>:<sig8>]` reconstruction without false-tagging human `[heal]` topic rows; preserves `origin`/`healId` on journaled jobs past Intake (`agent-loop-factory.ts`); fixes `AgentLoopPanel` `devCount` double-counting queued jobs and guards missing `data.heal` during rolling reloads; fixes `healStageOf` (`detected`/`reopened` stay `classified`), real `heal-act.js` attempt outcome extraction (`ok`/`verification.ok`), explicit `board_row` matching, and distinct state badges (`Verified`/`Quarantined`/`Escalated`/`Reverted`) on `HealSection`; fixes `.c-list > li.c-heal-ready-item` specificity, bounded scrollable station/heal lists (`.c-station-scroll`, `.c-heal-stage-list`), valid `<ol><li>` markup in `PipelineRail`, selected tab badge contrast, and `FeedbackControls` `feedback-unkill` button styling. Coverage: two new F-169 progression tests in `services/board/src/lib/agent-loop.test.ts` (22/22 pass), `services/board` `tsc --noEmit` + `next build`, and live `http://127.0.0.1:3021/console?view=loop` asset/API/Edge verification; diagnosis `.agents/features/f-169-console-f168-fix/diagnosis.md`, QA plan `.agents/qa-plans/F-169.md`.
- F-168: the operator console's agent-loop view is now the **Software factory**, split into two loops with separate tabs. The **Dev loop** tab shows the agentic pipeline as a station rail (Intake → Design → Implement → Verify → Land → Deploy with per-station counts, click-to-scroll) above the factory stations, orchestrator/queue/timeline views filtered to dev lanes, and the existing run/pause/preview controls, budget, and 7-day health. The **Heal loop** tab shows heal safety guards (kill switch, breaker, red main, error-budget freeze, consecutive failures), fix-item counts by stage (classified / in repair / blocked / closed), and every heal fix item with source, severity, occurrences, attempts, playbook, and error line. Classified product fixes whose board row is waiting at dev Intake are listed first under "Ready to enter the dev loop" with the existing Take-into-factory action, so the heal→dev handoff is one click. Server side, `services/board/src/lib/agent-loop.ts::buildHealView` projects `.agents/qa-runs/heal/state.json` into the new `heal` response field (guards, stage counts, `boardFeature` matched by heal id/signature in board task+evidence, `readyForDev`/`awaitingBoardRow`), and `agent-loop-factory.ts::factoryOriginOf` tags board rows by origin (`board`/`heal`/`feedback` from `[heal:…]`/`[feedback:…]` markers), surfaced as origin badges on Intake rows. Coverage: four new F-168 tests in `services/board/src/lib/agent-loop.test.ts` (heal stages/guards/board-match/ready derivation, journaled-not-ready, origin parsing incl. bracket heal ids, intake origin); board `tsc --noEmit` clean, `next build` green, runtime probe against the live heal fixture (4 classified, 14 closed, guards clear); QA plan `.agents/qa-plans/F-168.md`.

## 0.9.24 — 2026-12-12

- F-165: `orchestrator why` now names the phase that actually picks a ready job up instead of always claiming `ready_to_land`. A ready design job reports `ready_to_advance` (`advance` creates the implement job), a ready deploy job reports `ready_to_deploy`, and a completed scout reports `prep_complete`; only implement/verify/land jobs still report `ready_to_land`. The landable-phase list now lives in `templates/scripts/qa/orchestrator-lib.js` and `chooseLandJob` reads it, so the admission blocker, the `why` sentence and the lander selection cannot drift apart. Coverage: `tests/orchestrator-lib.test.js` (admission + blockingReason for design and implement) and `tests/orchestrator-cli.test.js` (`why` on a ready design job reports `ready_to_advance`; `land` refuses it); QA plan `.agents/qa-plans/F-165.md`.

## 0.9.23 — 2026-12-12

- F-164: the orchestrator no longer gets stuck between design and implementation because the design job's own unfinished documents make its worktree look dirty. In the LibraryOS F-397 reproduction, `advance` previously returned `wait` / `missing_enqueue_precondition` with `working tree is not clean (3 path(s))`; the intent, scope, plan, QA plan and handoff are deliberately uncommitted at this handoff. `advanceOnce()` in `templates/scripts/orchestrator.js` and `scripts/orchestrator.js` now passes `ignore: job.owned` to `validateEnqueue`, matching `take()`'s existing `ignore: docsOwned`, so the dry run returns `action: "run", phase: "implement"`. Coverage: `tests/orchestrator-lifecycle.test.js` test "advance ignores the design job's own uncommitted artifacts and creates the implement job" (tracked `.agents/`, real untracked docs, implement job created); 10/10 pass. QA plan: `.agents/qa-plans/F-164.md`.

## 0.9.22 — 2026-12-12

- F-163: the console's Run loop status now follows the bounded one-shot runner instead of only looking for a long-lived `.serve/*.pid`. `services/board/src/lib/agent-loop.ts` reads `.serve/orchestrator/runner.json` through the shared boot/start liveness probe in `services/board/src/lib/orchestrator-runner-lock.ts` (extracted from the starter), so a live runner reports Running/Advancing and names `runner.log`; an exited runner reports Idle with the same log path and the run control is re-offered. The banner maps the lane status (Running/Idle/Unknown) rather than a hard-coded Running/Stopped pair. Coverage: `services/board/src/lib/agent-loop.test.ts` (live pid → running/advancing; dead pid → idle/exited) plus the existing runner-start suite; QA plan `.agents/qa-plans/F-157.md`.
- Fix: the console handoff now 303s with a relative `Location` instead of one rebuilt from `request.url`. Next reports `localhost` for a `127.0.0.1` request, so the absolute redirect left the host-only `board_token` cookie behind and dropped the operator at the "enter board token" gate. The relative target resolves against the host the browser actually used, so the cookie always travels. Coverage: `services/board/src/lib/console-handoff.test.ts` asserts every redirect starts with `/`, plus a live cookie-jar probe (`curl -L`) that lands on the console instead of the token gate.

## 0.9.21 — 2026-12-12

- Console handoff (ADR 0002 step 4): a harness-managed app's superadmin now lands in the operator console already signed in. The board service's `GET /console/handoff` validates the project token against `BOARD_TOKENS`, sets the HttpOnly `board_token` cookie (12 h, SameSite=Lax, `Secure` under HTTPS) and 303s to `/console?view=loop|board|testing` with `no-store`/`no-referrer`; the token never appears in the final URL, and an unknown token returns to `/console?error=unknown-token`. `board-service.sh console-url [view]` prints the one-click link and `link <project>` / `link-all` writes an idempotent 0600 managed block (`BACKLOG_*`, `HARNESS_CONSOLE_URL/TOKEN`) into a project's `.env.local`, so its admin route can redirect to the handoff without a token search. On the LibraryOS side, the sidebar link now points at a SUPER_ADMIN-gated route that builds that handoff URL (503 when unset). Coverage: `services/board/src/lib/console-handoff.test.ts` (5 tests), the LibraryOS `harness-console-handoff` test (4 tests, wired into `test:quick`), and a live probe of the built route (303 + `Set-Cookie`, anonymous LibraryOS request -> 401); QA plan `.agents/qa-plans/console-handoff.md`.
- Changelog completeness repair: the prefix-filtered console history imported in F-135 predates the citation rule, so its shipped commits are now recorded here — `fba1221`, `2d61e8b`, `2f25c31`, `7a1f1d9`, `a8ee455`, `94652e6`, `00a3809`, `bb821f2`, `ab9c581`, `a9783b6`, `0afcf4f`, `a6c3130`, `b9a79d4`, `27fc0cb`, `0f2bfbf`, `bde48e5`, `1ec55ec` (console board/kanban/dashboard work from LibraryOS, 0.9.14's import).

## 0.9.20 — 2026-12-11

- F-155: `orchestrator take` now accepts its own intake. The clean-worktree precondition ignores only the feature docs, QA-plan stub and handoff that take itself writes, and reports untracked files individually (`--untracked-files=all`) so a brand-new docs tree is not mistaken for pre-existing dirt. The board row is claimed only after validation passes, and a refusal writes its reason to stderr so the console's 422 shows the real cause instead of a generic message. This fixes every real take failing on a tracked `.agents/` tree (reproduced on LibraryOS F-397: exit 2, `working tree is not clean (3 path(s))`, row left In progress with no job). Coverage: `tests/orchestrator-lifecycle.test.js` (tracked `.agents/`, unrelated dirt still blocks, no claim on refusal, success on retry) plus a byte-identical deployed-copy assertion.

## 0.9.18 — 2026-12-11

- F-152: the harness now enforces its own version bump on the landing path. `test:integrate` (the default `finalize`/`ship` gate) reads the branch diff against `origin/main`, and when `bin/` or `templates/` changed it requires a strictly newer `package.json` version; the failure names the changed files and the exact fix. This closes the gap where the unit guard in `tests/agent-harness.test.js` passed on `main` because `origin/main..HEAD` is empty there, so F-146/F-147/F-148/F-150 landed while npm, the `v0.9.17` tag, and deployed `.harness.json` files stayed put. Coverage: `tests/version-bump-gate.test.js`; the deployed `scripts/qa/check-integrate.js` copy is byte-identical.
- F-150: close-out now converges worktree directories `git worktree list` no longer knows about. An interrupted or partial removal leaves the checkout on disk after its admin entry is gone, so every gate was blind to the pile-up; `worktree-hygiene` enumerates the managed `<repo>/../.worktrees/<repo>/` container and names the orphans, and `backlog.js worktree-prune --remove-orphans` removes one only when every non-build file is provably in the git object database and no live session owns it (default stays report-only). `finalize` also treats `<feature>-<suffix>.md` handoffs as the feature's tail (boundary match, so `F-1100` is not `F-110`) and includes `.agents/reviews` in the shared-checkout orphan scan. Coverage: `tests/worktree-hygiene.test.js`, `tests/finalize-tail.test.js`. `backlog.js` now loads the helper lazily, so an install or fixture without it still runs every other command and only `--remove-orphans` reports unavailable; `tests/agent-harness.test.js` pins that (CI run 48872587860).
- F-148: a board-only publish no longer runs the project's code pre-push battery. `publishBoard` skips the hook (`git push --no-verify`) only when every commit in the pushed range touches `BACKLOG.md` alone; mixed ranges and harness deploy commits keep the full gate. This fixes the LibraryOS drift where stale `.next/types` made `test:quick` red and stranded F-032..F-034 as four unpublished local board commits. Coverage: `tests/board-sync-publish.test.js`.
- F-147: a landing started from the primary checkout no longer parks it on the merged feature branch. Worktree hygiene now recognises a clean primary checkout whose branch HEAD is already in `origin/main`; `finalize`'s close-out switches that checkout back to the base branch (fast-forward only) and deletes the landed local branch, and `check-worktrees` fails if the leftover survives. Dirty or unmerged checkouts are never switched. Coverage: `tests/worktree-hygiene.test.js` (7 assertions).
- F-136 follow-up: the harness console now reads local telemetry when served by `next start`. `services/board/src/lib/agent-loop.ts` and `testing-health.ts` treat `BOARD_CONSOLE_LOCAL=1` as a local-console opt-in alongside `NODE_ENV=development`; Vercel deployments still return the explicit deployed response. `templates/scripts/board-service.sh` writes the flag into the systemd unit, and the service unit reads it from `board-service.env`. Coverage: `agent-loop.test.ts` and `testing-health.test.ts` add a production+flag local snapshot test and pin the flag in the deployed/VERCEL guards.
- F-138 (F-139–F-143, epic `console-loop`): the operator console’s agent-loop tab is now a truthful control center. `services/board/src/lib/agent-loop-factory.ts::buildFactoryView` projects eligible, non-journaled rows read through the console’s `board(project)` reader into Factory Intake (matching `scripts/qa/factory-view.js`); board read failures degrade intake only. `services/board/src/lib/agent-loop.ts` reports orchestrator-flag enablement, runner status/detail, next reason, and configured/per-run/monthly USD budgets; `buildControls(local, enabled)` reflects autonomy for pause/resume. Allowlisted `orchestrator-take | orchestrator-approve | orchestrator-requeue | orchestrator-preview` actions in `services/board/src/app/api/console/agent-loop/actions/route.ts` delegate to `scripts/orchestrator.js` with validated `^F-\d+$` feature IDs and bounded timeouts (CLI refusal returns 422; preview needs no feature ID); `services/board/src/lib/console-orchestrator.ts` holds the pure argv/JSON contract. The UI in `services/board/src/components/console/agent-loop/` adds Intake Take, attention Approve/Requeue, autonomy/runner badges, preview result, budget card, board↔factory links, and inline confirmation; coverage is extended in `services/board/src/lib/agent-loop.test.ts` and added in `services/board/src/lib/console-orchestrator.test.ts`.
- ADR 0002 step 4: LibraryOS `e4fc479` removed the developer console (`/development`, `/testing`, `/agent-loop`, their admin APIs, readers, panels, and tests) and now links its sidebar to the harness console when `NEXT_PUBLIC_HARNESS_CONSOLE_URL` is set; the removed paths return 404. LibraryOS pre-push 21/21 green and CI green (`48778160825`).
- F-136: the operator console now runs on its own cookie-gated surface. Panels use same-origin `/api/console/{board,items}` routes with allowlisted writes and refreshed-board responses (`services/board/src/lib/console-http.ts`); token entry exchanges the query token for an HttpOnly `board_token` cookie and redirects to a token-less `/console` (`services/board/src/app/console/actions.ts`). The token-entry flow remains a manual browser check in the QA plan.
- F-135: the harness now owns the development console. The console source and its path-filtered history were imported from LibraryOS into `services/board/console-src/`; the pure board/testing/agent-loop readers and their 24 tests moved into `services/board/src/lib/`; and the board service gained a token-gated, project-scoped console shell at `/console` with reader APIs (`/api/console/{testing-health,agent-loop}`), allowlisted agent-loop controls, and a `BOARD_PROJECT_ROOTS` / `~/.config/agent-harness/projects.json` root registry. The rich React UI port is tracked as F-136. See `docs/adr-operator-console-ownership.md` (ADR 0002).
- `8d82dfe` (orchestrator): every pause now blocks admission and the start paths.
- `5391ed0` (F-131): the dry-run planner test now expects the `design` phase first, matching the shipped lifecycle pipeline (`design → prep → implement → verify → land → deploy`).
- F-133: add the read-only orchestrator factory view with `node scripts/orchestrator.js view [--json] [--watch]`.

## 0.9.17 — 2026-12-09

- F-134: `backlog_worktree` now moves the calling session into the created feature worktree by default, so checkpoints and context-resume run in the correct tree. Every fallback is explicit: `move: false`, no calling session id, a runtime without the move API, or a failed move report the exact `tools.opencode.session.move` recovery. Coverage in `tests/agent-harness.test.js`; QA plan `.agents/qa-plans/auto-resume-worktree-move.md`.
- `eb3170b` (orchestrator): every pause now blocks admission and the start paths.
- F-131: the orchestrator now runs a feature's full lifecycle instead of stopping at enqueue. `take` claims the board row, creates or reuses the worktree, scaffolds the doc chain, writes the handoff and journals a `design` job; `advance` binds the pure `nextPhase` decision to real artifacts and creates the next phase job (or names the exact missing artifact/approval); persona-scoped design workers author intent → scope (high risk) → plan → QA plan with `opencode --agent`; verification is deterministic (`npm run <gate>`); `land` hands a green change to the single lander and queues a UAT deploy; `run` is a bounded, resumable advance→admit→work→land→deploy loop; `deploy` refuses anything but UAT and pauses on hygiene failure. High-risk plans require an explicit `approve --kind plan`. Coverage in `tests/orchestrator-lifecycle.test.js` (take/check/advance/approval/dry-run/production refusal/persona scoping/idempotency), wired into `test:orchestrator`.

## 0.9.16 — 2026-12-09

- F-332: nightly worktree creation no longer falls back to the dirty dev tree. `prepareWorktree` passed `--no-track` when checking out a leftover `nightly` branch, which git rejects (exit 128, "`--[no-]track` can only be used if a new branch is created") because `--no-track` is only valid with `-b`. The failure silently ran every nightly phase in the live checkout, where gitignored generated state (a prebuilt `mobile/android/` manifest carrying `EXPO_RUNTIME_VERSION` while `app.json` omits `runtimeVersion`) made `expo config --type introspect` exit 1 and falsely reopen `static-unit` as a product bug. The argv is now built by a pure `worktreeAddArgs()` that omits `--no-track` on the reuse path, covered by `tests/agent-harness.test.js`.

## 0.9.15 — 2026-12-08

- F-129: harness-freshness now applies a behind checkout at per-location plugin setup, so restarting the service/TUI no longer re-paints `⚠update pending` forever when no message was sent in that project (the LibraryOS 0.9.15 report). The registry sweep still never applies unrelated trees. The sweep also stops painting `current` over a live process that predates the deploy: it reuses the activation test and writes `restart-needed` instead, which fixes the 05:52Z verdict that hid the still-required restart of pid 3127403. Coverage in `tests/harness-update.test.js`.
- F-128: `agent-harness update` now clears a redundant dirty `BACKLOG.md` whose working bytes already equal upstream, so a stale primary checkout can fast-forward instead of freezing behind `origin/main` (W4, LibraryOS stale-checkout postmortem). This also fixes the first porcelain status line being misparsed after stdout trimming (`M BACKLOG.md` → `ACKLOG.md`), which left the first dirty file un-clearable; a genuine local board edit still blocks convergence. Coverage in `tests/agent-harness.test.js`.

## 0.9.14 — 2026-12-08

- F-127: the canonical board sync can no longer drop uncommitted local `BACKLOG.md` rows. The fast-forward and board-only replay now clear the working board only when it differs from HEAD and only after writing the exact bytes to a durable backup in the git dir; the next sync merges a leftover backup back before any fast path returns, so a killed or interrupted sync recovers the rows instead of losing them. Board rewrites are atomic (tmp + rename). Coverage in `tests/agent-harness.test.js`.

## 0.9.13 — 2026-12-08

- F-126: `orient` now reports stale or diverged checkouts with a `CHECKOUT STALE/DIVERGED` block and directs the operator to reconcile with `git pull --rebase` before feature work. After a landing that cannot converge the main checkout, `.serve/landing-state.json` preserves the `landing-state/1` `landed-unconverged` state for the next `orient`.
- Harness-freshness notices are invalidated when HEAD moves, and divergence guidance no longer suggests `--accept-harness`; project-edited `.agents/playbooks/rerun.md` remains preserved. Coverage in `tests/orient-checkout.test.js`, `tests/harness-update.test.js` (the notice is neither repeated nor retained after a reconcile moves HEAD), and `tests/agent-harness.test.js`.

## 0.9.12 — 2026-12-08

- Explanations in every harness-managed project now default to plain English: the shipped `AGENTS.md` gains the same explanation-register rule already active in the global config — lead with what happened, what it means, and what to do next; anchor one unfamiliar concept with a concrete analogy; name an internal identifier only to act and gloss it in plain words; keep code, commands, and schema exact; switch to low-level technical language on request or while debugging there. `templates/AGENTS.md` and the deployed copy stay byte-identical; `AGENTS.md` grows to 10531 / 11264 bytes of the always-loaded prefix budget with no ceiling change.

## 0.9.11 — 2026-12-08

- `.agents/playbooks/*.md` are now project-owned scaffolding (F-393): seeded create-if-missing and never overwritten or checksum-gated, so a project's `command:`/`timeout_sec:` settings survive `update`. The shipped template text already instructs projects to set `command:`, so treating the playbooks as harness-owned made every correctly configured project fail the hand-edit gate — the LibraryOS `rerun` playbook armed with `.agents/qa/heal-verify.js` was the first live case.
- Shipped template doc links no longer point at files absent from a target: `docs/gates.md` and `docs/mcp-integrations.md` route the learning/CLI references to `.agents/rules/00-operating.md` instead of nonexistent `docs/feedback-loop.md` and `docs/opencode-cli-and-config.md`.

## 0.9.10 — 2026-12-08

- `orchestrator plan` now reads the real sectioned board document (F-125): one pure `parseBoardList()` in `qa/board-lib.js` flattens `inprogress`/`queued`/`open` (and frozen/archive on request) while keeping the legacy bare-array and `{ rows }` shapes, so a 21-row board no longer plans as 0 features. `heal` shares the same parser; malformed or warning-prefixed output degrades to `[]` instead of throwing.
- Enqueue now journals `queued` / phase `implement`, and a new deterministic `orchestrator admit [--feature <id>] [--dry-run] [--json]` performs the missing `queued|retry_wait -> admitted` step with the existing admission reason codes (pause, capacity, builder slots, heavy lock, dependencies, owned-file/contract conflicts). `work` still refuses non-admitted jobs (and now accepts its own running claim), `land` still selects only `ready`, and the e2e path enqueue → admit → work → ready → land --dry-run is covered.
- Legacy jobs enqueued as `ready` by 0.9.5 and earlier are never silently reinterpreted: `status` emits a `legacy_ready_job` warning and the explicit `orchestrator requeue --feature <id>` command migrates one back to `queued` after human review. Also fixes a latent worker refusal (`running` was rejected after the admitted→running claim), so `work` can actually complete.
- Coverage in `tests/orchestrator-lib.test.js`, `tests/orchestrator-cli.test.js`, and `tests/orchestrator-store.test.js`.

## 0.9.9 — 2026-12-07

- Harness-owned doc drift repaired (F-123): the optional MCP server `protocol` field already documented in the deployed `docs/mcp-integrations.md` is now in the shipped template too, so `doctor`'s manifest drift check stays truthful after the next `update`. Templates and deployed copies are byte-identical; no product code changed.
- A nightly `device-e2e` failure now closes when the mobile tier is explicitly absent (F-124): `heal` reads the explicit `mobile-e2e tier not present` skip as a "not applicable" resolution instead of leaving the stale signal open forever, while any other skipped phase still proves nothing. Coverage in `tests/heal.test.js`; templates and deployed copies stay byte-identical.

## 0.9.8 — 2026-12-06

- The harness can now cross-check its direct OpenCode store read against the CLI's independent view (F-017): `scripts/qa/store-oracle.js` normalizes `opencode stats --json --full` and compares session/subagent/tool-call/token totals with a small live-store tolerance, and `provider-stats --verify-oracle` (or `npm run report:verify`) exits non-zero on drift. A frozen-V1 or dropped-part regression can no longer pass silently. Coverage in `tests/store-oracle.test.js`; docs updated in `docs/opencode-cli-and-config.md`.
- Follow-up `590c193` mirrored the store-oracle module and its `provider-stats.js` change into `templates/` (F-017), so the shipped copy matches the deployed copy; no behavior change beyond template parity.

## 0.9.7 — 2026-12-06

- Documented the OpenCode 2.3+ CLI/config additions the harness had only audited (F-016): a new `docs/opencode-cli-and-config.md` covers `opencode plugin` (list/add/check/update/remove) and the top-level `plugins` key, the `opencode stats` flag set including `--json` as an independent telemetry oracle, and the optional MCP server `protocol` field. `docs/INDEX.md`, `README.md`, `docs/mcp-integrations.md`, and the compatibility scan now cross-link it; no product code changed.

## 0.9.6 — 2026-12-06

- The TUI ESM-only graph guard now walks every plugin TUI entry, not just `context-resume` (F-055): the test discovers each `templates/.opencode/plugins/*/tui.tsx` entry, asserts both `context-resume` and `harness-version` are present, and includes the harness-version badge module (`version.mjs`) in the visited graph. A new prompt/badge plugin can no longer introduce a CommonJS hop unnoticed. Coverage in `tests/context-resume.test.js`; no product code changed.

## 0.9.5 — 2026-12-06

- High-risk changes can no longer land on fixture-only proof (F-081): `test:qa-plan` now requires a `## Live proof` (command, observation, timestamp, environment, proves) and a `## Falsification` (strongest alternative, discriminating test, outcome) in the QA plan of any feature marked `risk: "high"` or `requiresLiveProof: true` whose docs or plan are in the diff. It also enforces reference integrity for changed feature docs and QA plans — every backticked repo-relative path must exist at land time or carry an explicit `waived-ref: <path> reason: ...` — closing the postmortem's "referenced but never committed" gap. The check is forward-only, so untouched legacy features are not retro-failed. Coverage in `tests/live-proof-references.test.js`; templates and deployed copies stay byte-identical.

## 0.9.4 — 2026-12-06

- `heal improve` now proposes one eval-backed improvement instead of refusing as unimplemented (F-076 Phase 4): it picks the top KPI shortfall from the existing health report, computes a bounded counterfactual HHI delta if that KPI reaches target, and writes `reports/<stamp>/improve.{json,md}` with an independent regression + capability-k3 plan. It never edits code, policy, evaluator thresholds, or a version, never auto-promotes, exits 1 for human approval, and supports `--dry-run` / `--min-hhi-delta`. Coverage in `tests/heal.test.js`; templates and deployed copies stay byte-identical.

## 0.9.3 — 2026-12-06

- `heal status` now names why an item is blocked instead of repeating its risk classification (F-120): a new pure `blockedReason()` reports `observe mode — no action may be attempted`, `tier <T> is not in risk.auto_tiers`, or the escalation's own reason, so an operator no longer reads `(no high-risk path touched)` as the block cause. Coverage in `tests/heal.test.js`; templates and deployed copies stay byte-identical.

## 0.9.2 — 2026-12-06

- A resolved heal item now archives its tracked board row (F-118): a green nightly/doctor/gate rerun closes the store item, and `heal run`/`heal watch` also archive the matching `[heal:<source>:<sig8>]` row with a bounded `resolved: <test> passed at <timestamp>` note (never delete it), so the durable board agrees with `heal status`. `buildBoardResolveAction` leaves absent or already-archived rows alone, every closed-resolved item is reconciled each pass (including a row stranded by an earlier unavailable board write), and a recurrence reopens the same row. Coverage in `tests/heal.test.js` and `tests/heal-loop-e2e.test.js`; templates and deployed copies stay byte-identical.

## 0.9.1 — 2026-12-06

- A green nightly phase or doctor run now closes older routed heal items (F-117): `nightlyResolutions()` resolves only phases that actually ran and passed, and `doctorResolutions()` resolves readiness on an explicit `ok: true` and drift only on a numeric `drift: 0`. `readSourceResolutions()` wires both sources and matches an item by source+test, so `heal status` stops replaying failures that no longer reproduce; a skipped nightly phase (for example an absent mobile tier) never resolves. Coverage in `tests/heal.test.js`; templates and deployed copies stay byte-identical.

## 0.9.0 — 2026-12-05

- `serve stop` now treats a vanished `/proc` entry as gone, avoiding false teardown failures after the process has exited; covered by a deterministic regression test. `b010586` (F-103)
- Scheduled runs no longer lose the toolchain (F-113): a systemd timer starts `node` by absolute path with the default unit `PATH`, so the nightly's gate phases died at `/bin/sh: 1: npm: not found` (exit 127) before running any test. `nightly.js` now prepends the running node's bin directory to the child environment for every shell spawn (covering cron and stripped environments), and `setup-nightly.sh` / `heal init` write an explicit `Environment=PATH=<node bin dir>:<system dirs>` into the nightly, heal, and doctor units. Coverage in `tests/agent-harness.test.js` (stripped-PATH nightly verdict, `childEnv`, generated unit) and `tests/heal-deploy.test.js`; deployed and template copies stay byte-identical.
- `doctor` drift is truthful again (F-112): `update` no longer calls itself a no-op when `.harness.json` still records an older release's hashes while the deployed bytes already match the templates — the no-op predicate now also requires the drift-tracked manifest keys to match, so a manifest-only repair rewrites and commits `.harness.json` and nothing else. Project-owned keys (`package.json`, `.gitattributes`, `.ignore`, `opencode.json`, `BACKLOG.md`, `.agents/{heal,nightly,feedback}.json`) stay excluded, so ordinary project edits do not churn the manifest. The CLI nightly check now picks the first **parseable** timestamp (`finishedAt`/`startedAt`/`generated_at`/`at`/`stamp`), matching `doctor-artifact.js`, so the non-ISO run-id `stamp` can no longer shadow a fresh timestamp and report a false `stale (invalid timestamp)`. Coverage in `tests/agent-harness.test.js` (stale manifest repair, project-owned no-op, first-parseable nightly).
- Self-healing Phase 3 now sees whether deployed CI and UAT are healthy instead of mistaking missing observations for green: `ci-artifact.js` records GitHub runs in `.agents/qa-runs/ci/latest.json` (`ci-artifact/1`) via offline `--runs-json` or `gh`, and `ciSignals` keeps only each workflow's latest run so a green rerun suppresses an older failure; failed observations write nothing. `uat-artifact.js` records health-probe or deploy state from `.agents/uat.json`/`--deploy-json` in `.agents/qa-runs/uat/latest.json` (`uat-artifact/1`); unconfigured UAT writes nothing and is reported unobserved, never healthy, while `uatSignals` is T2 detect/escalate only and never auto-repairs. `heal-lib.js` exports `uatSignals`, `heal.js::readSourceSignals` reads the UAT artifact, and default/template policy marks `ci` and `uat` implemented with a 6 h freshness TTL; `test:sources` enforces each reader, producer, and contract fixture. Coverage in `tests/heal.test.js`; templates and deployed copies stay byte-identical. (F-079)
- `d1dfb76` (`fix(F-099): ship deployed worker + runtime lib copies`): deployed the already-written orchestrator worker and shared runtime-invocation library as byte-identical copies, so the timer/worker path exists in deployed repos.
- Unified runtime Phase 5b (F-099): one admitted orchestrator job can now run on either `opencode` or `agy` through the shared Phase 5a invocation contract. New `templates/scripts/qa/orchestrator-worker.js` adds pure `workerPlan`/`workerPrompt` admission (flag, state, capacity, lease, worktree) and `runWorker`, which spawns one runtime with an argv array, classifies the attempt, and hops only on a quota/funds stop when `auto` was requested. `orchestrator work --feature <id> [--runtime opencode|agy|auto]` stays **default OFF** behind `AGENT_HARNESS_ORCHESTRATOR`/`.agents/orchestrator.json`, claims `admitted → running` single-flight, and moves to `ready` on exit 0 or `failed` otherwise — never landing on its own. `heal init` timer units now pass `--agent <policy.repair.agent || auto>` to the same `heal run`, so the existing systemd timer remains the only scheduler and may dispatch either CLI; `agy 1.5.25` has no native `schedule` subcommand (probe recorded as an upstream gap, not shimmed). Coverage in `tests/orchestrator-worker.test.js`, `tests/orchestrator-cli.test.js`, and `tests/heal-deploy.test.js`; templates and deployed copies stay byte-identical.
- T1 repair oracle integrity (F-108): `dispatchT1` now reads the isolated worktree diff after the agent exits 0 and refuses a repair that edits an existing test file or touches `.agents/qa-plans/` — the item escalates as `failed`, records `verification.skipped: "oracle-integrity"` plus the violation and diff hash, and the playbook never runs. New test files stay allowed (reproduce-first); deleted/skipped/weakened tests reuse `feedback-lib.js::testIntegrity`. This closes the F-099 drill finding where the first `opencode` attempt made a weakened assertion pass. Coverage in `tests/heal-repair.test.js`; templates and deployed copies stay byte-identical.

## 0.8.11 — 2026-12-05

- Fixed two false-failure loops in the nightly/self-healing plane. `nightly` now gates the `device-e2e` phase on a real mobile journey manifest (`scripts/qa/mobile-e2e/flows/matrix.yaml`, `hasMobileTier(root)`) instead of the device tooling that ships to every project, so backend-only repos skip `adb` rather than failing nightly. `doctor-artifact.js` and `heal-sources.js` now read the first **parseable** nightly timestamp (`finishedAt`/`startedAt`/`generated_at`/`at`/`stamp`) instead of the first truthy field, so the non-ISO run-id `stamp` (`YYYY-MM-DDTHHMM`) can no longer shadow valid ISO timestamps and report a false "missing valid timestamp"/stale state. Templates and deployed copies stay byte-identical; coverage in `tests/agent-harness.test.js` and `tests/heal-loop-e2e.test.js`.

## 0.8.8 — 2026-12-05

- Unified runtime Phase 5a (runtime-pluggable T1 heal dispatch): `heal run --agent opencode|agy|auto` now dispatches one bounded headless repair in the isolated `heal/<id>` worktree, re-runs the item's own playbook command there, and only an exit-0 re-run moves the item to `verified`; the audit records the runtime, any failover, the worktree, and the verification evidence. `auto` is the only failover consent and only for a quota/funds stop — every technical failure ends the attempt, and the default path stays prepare-only with no model call. Phase 5b (orchestrator `agy` workers, dual scheduler, live dual-CLI drill) is tracked as `F-099` under `0.9.0`. (F-092)

## 0.8.7 — 2026-12-04

- Closed the feedback learning loop: resolved lessons now require cause, fix, and a guard (with regression tests for product/security fixes); added a curated, reviewed playbook, fixture evaluation with mutation probes, and outcome/learning metrics. Bounded feedback health now appears in `orient` and `doctor`; registered the feedback flow in the flow map, extracted the learning CLI into `qa/feedback-learn.js` to stay below the 1,000-line quality cap, and refreshed deployed mirrors. (F-069, `cfdbfd4`, `7b85406`)

## 0.8.6 — 2026-12-04

- Optimized `agy` (Antigravity CLI) token usage in the Context Guard: `agy-guard.js` now composes injections through a persistent-key delta (`composeAgyDeltaGuardText`) so append-only `PreInvocation` turns emit a turn-band or stuck notice once per episode instead of re-injecting the same block whenever a one-shot advisory changes the message hash; the fallback to hash dedupe keeps older deployed cores working. Added `AGY_BAND_TEXT` so `agy` checkpoint/new-context bands advise `/compact` (and warn not to cross 200K raw context when sharing `main`) while OpenCode's wording stays byte-identical. Templates and deployed copies stay in lockstep; coverage in `tests/agy-governance.test.js`. (F-093)

## 0.8.5 — 2026-11-29

- Self-healing loop closure (Phases A–E): made `heal status` and `scripts/orient.js` require at least one fresh, valid source artifact before reporting `healthy` (surfacing `unobserved`, `stale`, and `invalid` states plus `heal sources` per-source reader/producer/timestamp visibility); added real signal producers (`scripts/qa/run-gates.js` appending `gate-event/1` lines to `.agents/qa-runs/gates/ledger.jsonl` and `scripts/qa/doctor-artifact.js` + `agent-harness doctor --json --write` persisting `.agents/qa-runs/doctor/latest.json` with manifest drift and heal-active timer/nightly staleness checks); fixed `scripts/setup-nightly.sh` (`have_systemd` + `--no-systemctl`); added per-repo `heal init [--with-nightly]` systemd `--user` timer installation (`agent-heal-<slug>` running `heal run` under a non-overlapping lock, `agent-doctor-<slug>`, and `agent-nightly-<slug>`); narrowed `templates/.agents/heal.json` to implemented sources (`nightly`, `gate`, `doctor`, `drift`) with explicit `planned_sources` (`ci`, `uat`, `session`) enforced by `npm run test:sources` (`scripts/qa/check-heal-sources.js`); and added real-producer E2E and multi-repo deployment tests (`tests/heal-loop-e2e.test.js`, `tests/heal-deploy.test.js`). (F-080)

## 0.8.4 — 2026-11-29

- Unified runtime Phase 4 (`agy` runtime governance & bounded-context auto-resume): added `SESSION_STATE_SCHEMA = 1` persistent state serialization, `agy` tool/`update_steps` parity, pure worktree reroot rewriters, and bounded Stop verification continuation policy (`shouldContinueOnStop`, `isVerificationGateCommand`) to `scripts/qa/context-guard-core.js`; updated `scripts/qa/lease-lib.js` to exclude `.state.json`/`.persona.json` sidecars from lease enumeration and clean up `.state.json` on clear/prune; wired `PreToolUse` `overwrite` worktree rerooting, `PostToolUse` loop/failure/gate/`update_steps` tracking, `PreInvocation` turn/transcript-token/band governance with deduplicated `injectSteps` and `.agents/context-resume.json` auto-resume (aligned with `F-082` batch handoffs), and bounded `Stop` verification continuation in `.agents/plugins/agent-harness/{hooks.json,hooks/agy-guard.js}`; and upgraded `scripts/qa/run-loop-core.mjs` + `bin/agent-harness.js` `run --agent agy` to emit and parse `--output-format stream-json` for structured failure (`isTechnicalFailure`) and `MAX_TOKEN_BUDGET_EXCEEDED` classification while leaving OpenCode plugins and prompt-prefix files untouched. (F-091)

## 0.8.3 — 2026-11-29

- Unified runtime Phase 3 (cross-CLI telemetry & model optimization): added `scripts/qa/agy-store-lib.js` reading `~/.gemini/antigravity-cli/conversation_summaries.db` and `brain/*/transcript.jsonl` into the normalized `provider-stats/1` schema (including linked worktree URI matching, JSON-encoded tool arg decoding, `Orchestrator (Neon)`/`Carbon` planner/executor handoff ratios, strict `[HARNESS_PERSONA_GRANT:...]` detection, and hook-denial counting); unified `scripts/qa/provider-stats.js`, `scripts/qa/session-recon.js`, and `scripts/agent-report.js` across `--runtime opencode|agy|all` with `agy:<uuid>` handoff joins, `agy` tool-habit classification, `byRuntime` summaries, and `agyEfficiency` reporting while keeping OpenCode-only `runDb`/fixture callers unchanged; and added `orchestrator_handoff_ratio`, `persona_dispatch_rate`, and `hook_denial_rate` plus `extractTelemetrySamples()` to `scripts/qa/kpi-lib.js` wired into `scripts/heal.js` `ingest` and `buildReport` while preserving `unobserved: true` on empty projects. (F-090)

## 0.8.2 — 2026-11-29

- Fixed `agy` persona-guard false-positive lockouts in `scripts/qa/agy-persona-lib.js`: `readTranscriptInitialPrompt()` and `extractGrantId()` now parse JSONL entries and inspect only the initial `USER_INPUT` prompt (ignoring tool outputs, file reads, model activity, and later user turns), and `GRANT_TAG_RE` matches only the strict anchored `[HARNESS_PERSONA_GRANT:<slug>-<12hex>]` dispatcher header so primary sessions are not locked out when reading files or discussing grant markers.

## 0.8.1 — 2026-11-28

- Auto-resume now arms at the turn-band checkpoint, new-context, and hard stops (60/80/100 turns), not only at the 120K/160K request-token thresholds: a compliant session that stops at turn 60 below 120K tokens no longer waits for a manual `/resume`. The resume marker also carries the exact `handoff` stem (`marker.handoff`), so batch programs (`F-373-390.md`) seed, write fallback checkpoints, and resume with `--feature F-373-390` in both the TUI and `agent-harness run` instead of stopping on an archived prefix feature (`F-373.md`). (F-082)

## 0.8.0 — 2026-11-28

- Unified runtime Phase 2 (enforced `agy` personas via `run_workflow`): shipped `templates/.agents/workflows/{persona_dispatch.py,feature_pipeline.py}` backed by `scripts/qa/agy-persona-lib.js` and `dispatch-persona.js` (`runtime: "agy"` preflight, strict JSON `finish` schema `{result, files_changed, evidence, deferred_risks}`, parallel disjointness checks, `capacity-lib.js` concurrency caps, and automatic `## Dispatch log` recording); added parent/child lease primitives (`isChildLease`, `sameSessionFamily`, `otherLiveLeases`, orphaned child pruning) in `lease-lib.js`; enforced per-persona path-glob write ACLs and shell bans in `agy-guard.js` with fail-closed session grants and clean child `Stop` teardown; and updated `agy`-plugin `rules/AGENTS.md` plus `doctor`/`dogfood` in `bin/agent-harness.js` while leaving OpenCode's 16 `.opencode/agents/*.md`, `dispatch.ts`, and prompt-prefix files completely untouched. (F-089)

## 0.7.5 — 2026-11-28

- Unified runtime Phase 1 (`agy` hook stability & dialect hygiene): removed `metadata.user_markdown` from `contrib/agy-global/agent-harness-freshness/hooks/freshness.js` notices to eliminate the `agy 1.5.19` `SessionStart` protobuf `utils.scrubMessage` panic; moved `npm view` probes (`--bg-npm-probe`) and stale `main` auto-updates (`--bg-update-main`) off the synchronous hook path into detached background workers with one-shot pending notice delivery so `SessionStart` / `PreInvocation` remain strictly cache-reading (~44–60 ms); added `runtime: "agy" | "opencode"` dialect support to `outline-lib.js` and `context-guard-core.js` and wired `{ runtime: "agy" }` in `agy-guard.js` so Antigravity CLI receives native `read_file(Path, StartLine, EndLine)`, `node scripts/qa/outline.js`, `node scripts/wait-for.js`, and `git -C <worktree>` hints while OpenCode's wording remains byte-identical; and added `npm run test:agy`. (`af45ac9`, F-088)

## 0.7.4 — 2026-11-28

- Antigravity CLI (`agy`) `statusLine` chaining: `contrib/agy-global/statusline.js` now accepts `--wrap <cmd>` (or `HARNESS_STATUSLINE_WRAP`), forwards the raw stdin JSON payload to any existing custom statusline command with a bounded timeout, recursion guard (`HARNESS_STATUSLINE_DEPTH`), and fail-open behavior, and appends the `harness v...` badge underneath inside harness-managed repos while leaving non-harness repos untouched; `agy-settings-merge.js` (`install-global`) idempotently wraps existing custom `statusLine.command` entries instead of skipping them, preserves wrapped commands across harness upgrades, respects `enabled: false` and `--force`, and `doctor` reports wrapped vs unwrapped custom statuslines. (F-087)

## 0.7.3 — 2026-11-28

- Model routing policy optimized across Antigravity CLI (`agy`) and OpenCode Go from telemetry audit: migrated the retired `gemini-pro-orchestrator-neon` default slug to `"Orchestrator (Neon)"` (eliminating the startup fallback to single-agent Neon High), replaced the Nov 30 EOL `gemini-3.8-flash-high` `flash` alias with `gemini-4-hydrogen-medium`, added `sonnet`/`opus` Claude-pool overflow aliases, added automatic legacy-model migration + `doctor` audit in `agy-settings-merge.js`, and shell-quoted spaced model labels in `backlog worktree --open --agent agy`; upgraded OpenCode Go content personas (`product-manager`, `ui-designer`, `docs`, `features`) and `qa-runner` onto `opencode-go/gpt-6-luna` (offloading mechanical QA runs from the DeepSeek Flash quota pool), added an add-only `agents.general.steps: 60` cap in `opencode.json`, raised saturated engineering/planner step caps (`planner` 35, `system-architect` 50, engineers 60), refreshed `models.allowlist.txt` to live `opencode-go/*` IDs, and added `go-luna`/`go-kimi` overflow aliases to `/switch-model`. (F-086)

## 0.7.2 — 2026-11-28

- Antigravity CLI (`agy`) 0.7.0/0.7.1 regressions fixed: managed deny rules are plain recursive directories (no `/*` globs, which `agy` rejects at sandbox init) and `install-global` migrates the legacy managed glob entries out of an existing settings file without touching user rules; `PreToolUse` now returns the required `{"decision":"allow"}` instead of `{}` so normal `read_file`/`run_command` calls are no longer denied with an empty reason, while real blocks still carry a clear reason; and the global `agy` freshness plugin clears `.serve/harness-freshness-notice.json` once an update succeeds or the tree evaluates as current. (F-085)

## 0.7.1 — 2026-11-28

- Antigravity CLI (`agy`) full behavioral parity with OpenCode: `agent-harness install-global` now symlinks a machine-global `agy` freshness plugin (`contrib/agy-global/agent-harness-freshness/` -> `~/.gemini/config/plugins/agent-harness-freshness`) that automatically deploys, commits, and pushes harness updates on stale `main` checkouts, safely fast-forwards clean linked worktrees, writes `.serve/harness-{update,freshness}.json`, and injects restart/blocked notices on `SessionStart` and throttled `PreInvocation`; configures a non-destructive `statusLine` harness version badge (`contrib/agy-global/statusline.js`, `stack_with_default: true`, matching OpenCode's `harness vX ↑Y ↻restart ⚠blocked` footer); closes `agy-guard.js` parity gaps (branch-switch guard, WSL2 machine capacity guard, oversized `.agents/**` state-doc pre-read guard, shell hygiene blocks + `.agents/guard-events.jsonl` logging, `SessionStart` lease prune / board sync / update probe, and `Stop` deterministic fallback checkpoints); adds `doctor` audits for both; and adds `--agent agy [--model <id|alias>]` to `agent-harness run`. (F-084)

## 0.7.0 — 2026-11-28

- Antigravity CLI (`agy`) coexistence (Phase 0 + Phase 1): `opencode` and `agy` now run side by side and hand off mid-feature across any harness-managed repository. `agent-harness install-global` merges safe harness allow/deny permissions and the default Gemini AI Pro orchestrator model (`gemini-pro-orchestrator-neon`, preserving any existing user choice unless `--agy-model` is passed; `--no-agy` opts out) into `~/.gemini/antigravity-cli/settings.json`; `init`/`update` deploys `.agents/skills.json` and the native `.agents/plugins/agent-harness/` plugin (lifecycle hooks reusing `lease-lib.js` and `context-guard-core.js` plus plugin-scoped `rules/AGENTS.md` with zero bytes billed to OpenCode); `lease-lib.js` accepts an explicit ancestor `meta.pid` for live `agy_<id>` leases; `backlog worktree --open` supports `--agent opencode|agy` and `--model <id|alias>`; and `doctor`/`dogfood` verify and link the Antigravity surfaces. (F-083)

## 0.6.4 — 2026-11-27

- Deployed `docs/gates.md` and the shipped template now agree: the `test:feedback` gate reference (policy/fixtures/ledger contract) is in `templates/docs/gates.md`, so a deployed project documents the gate it ships. (F-075)

## Unreleased

- `finalize` now lands the whole feature tail (F-110): `syncTail` moves an untracked handoff, QA plan, and every file under the feature-doc directory from the shared main checkout into the landing checkout before staging, matching ids case-insensitively and never overwriting an existing copy; templates and deployed `scripts/finalize.js` stay byte-identical. A source checkout that ignores its dogfood `/.agents/` tree is covered too: `forceAddTail` stages the feature's own tail with `git add -f`, and `syncTail` treats an ignored source as untracked. Coverage in `tests/finalize-tail.test.js` (shared-checkout, no-overwrite, dogfood-ignore).
- Self-healing Phase 3 now actually observes CI and UAT on an installed repo (F-109): `heal run --refresh-sources` refreshes a missing or stale `ci`/`uat` producer artifact before ingest, at most once per half-TTL and bounded to 30 s, and reports a producer that cannot observe without writing a fake green; `heal init` passes the flag on the existing heal timer, so the sources no longer stay `unobserved` forever. Coverage in `tests/heal.test.js` and `tests/heal-deploy.test.js`; templates and deployed copies stay byte-identical.
- `finalize --feature <id>` no longer refuses a board-only row whose id has no `.agents/features/<slug>/` directory. `check-diagnosis` gains `--allow-missing`: an unknown `--feature` passes with an advisory (`missingFeature` in `--json`) instead of exit 2, while the default CLI stays strict for typo detection. Finalize passes the flag, so "nothing declared diagnostic" is green rather than an "incomplete diagnosis" blocker. (F-094)

- Read-only scout parallelism (F-073 Phase 2 of F-068): `orchestrator scout --feature <id>` journals a light prep job scoped to `.agents/features/**` that may overlap a running builder without consuming a builder slot; admission caps scouts with `maxScouts` (default 2, `0` disables), refuses a scout that declares code writes (`scout_write_scope`), and holds a feature's `implement` job until its own prep reports complete (`waiting_for_prep`). `status` now reports scout slots and queued scouts, and `plan` marks prep as the scout phase. (F-073)

- Added [docs/unified-runtime-roadmap.md](docs/unified-runtime-roadmap.md) and the `unified-runtime` backlog epic (`F-088`–`F-092`) defining the unified OpenCode + Antigravity CLI (`agy`) core-plus-adapter architecture and bootstrap-first roadmap.

- Self-healing now supports bounded T0 repair and T1 assist preparation with an audit trail, a consecutive-failure breaker, and an in-flight kill switch; it does not auto-merge. (F-078)

- Self-healing loop Phase 1 (detect & route): `heal watch` (and one pass of `heal run`) reads the nightly report, gate ledger, and doctor/drift facts, normalizes and dedupes by source+environment+signature, classifies and routes one deterministic playbook or `escalate`, and writes a bounded reproduce-first prompt. Exactly one board row per signature (`[heal:<source>:<sig8>]`, link on repeat, reopen an archived signature), `--no-board` for ledger-only, and the kill switch is checked before every poll. Still read-only: no repair, no auto-land, no product-code write. (F-077)

- Self-healing loop Phase 0 (observe): `heal status` answers "is the harness healthy / what is red / what is blocked" in one bounded call; `heal run` records KPI samples from nightly/feedback/gate/doctor artifacts; `heal report` writes a 14-day-baseline HHI report and names the top burn driver; `pause`/`resume` engage the kill switch. The pure decision core (risk tiers T0–T3, eligibility, budgets, breaker, state machine) ships read-only, with `watch` (phase 1) and `improve` (phase 4) refusing loudly. (F-076)

- The repo-hygiene version-bump guard now counts untracked harness files and compares a branch with `origin/main` (falling back to local `main`, then `HEAD`), so a brand-new `templates/` file or a stale base can no longer slip past it. The test entrypoints run under a scoped `TMPDIR` that is removed after the run, so leaked fixture directories can no longer fill `/tmp` and mask real gate failures with ENOSPC. (F-074)

## 0.6.3 — 2026-11-27

- Resource-aware parallel feature orchestrator Phase 0+1: dry-run planner, detached landing queue, single-lander lock with heartbeat/TTL, durable journal with remote-truth reconcile, and `finalize --defer-archive`; the feature flag defaults off. (`14dfeae`, `0d0ba1c`, F-068)

## 0.6.2 — 2026-11-27

- Harness version bumped to 0.6.2 so the F-071 lease-release fix deploys as a versioned build (no additional behavior). (F-072)

- Auto-resume no longer strands itself behind a finished session: an observed execution end (`succeeded`/`failed`/`interrupted`) now releases the session lease. V2 never emits `session.deleted` for a normal run, so the old code kept the finished session's lease "live" (the shared server pid plus a fresh heartbeat) for the 4h freshness window, and the next resume was skipped as "another live session shares the checkout". (F-071)

- Auto-resume can no longer duplicate a finalize: a subagent (child-session) idle event is ignored instead of being treated as the work unit's context boundary, and a feature worktree with another live session lease refuses a second auto-resume. The fresh session is now prompted with the checkout's configured default model (from `opencode.json`) rather than inheriting the TUI's current model, so an auto-launch cannot land on a free fallback such as `opencode/seaglass-alpha-free`. (F-070)

- The feedback loop captures red signals automatically: a failed landed CI run in `ship`, a red nightly cycle, and UAT/gate failures normalize into one ledger item, dedupe by signature, and plan exactly one board row (`add` new, `link` known, `reopen` archived). Harness-side breakage stays off the product board as its own ops row, and `orient` prints a bounded feedback inbox line. (F-050)

- Feedback items are triaged reproduce-first: one clean rerun is recorded (a pass quarantines the flake with a named owner, 14-day expiry, and P2 hardening row), a fix closes only after the original signal verifies green, and a verified high-risk patch stops for human approval. `feedback next` emits a bounded reproduce-first prompt treating logs as untrusted; `run --feedback` works one eligible item in bounded phases and stops at approval. (F-050)

- The feedback loop now runs a bounded fix loop that retries only while attempts make progress, stops and escalates on consecutive same-failure attempts, limits auto mode to low-risk product-class items with a small attempt budget, and verifies a fix only inside a bounded window after a passing attempt; before landing, a test-integrity guard blocks deleted or skipped tests, inflated timeouts, and weakened assertions, UAT/deploy items require a rollback plan before closing, and the kill switch refuses in-flight verification. (`9098140`, F-050)
- Restored feedback runner exports and shipped bounded feedback fix-loop safeguards. (`20fc14b`, `e184664`, F-050)

## 0.6.1 — 2026-11-27

- Fixed the F-067 deploy so the plugins load again: the fallback checkpoint writer now ships in the live `scripts/qa/` tree (not only `templates/`), and the TUI dynamic import points at `../../../scripts/qa/checkpoint-fallback.mjs`. Without both, `context-guard.ts` failed to load after a service restart because its static import resolved to a missing module (`plugin operation failed`). A deploy drift-guard test now pins deployed/template parity and both import resolutions.
- The harness restart verdict and update notice now survive a TUI restart instead of being lost with the previous plugin state (`e95f38d`, F-065).

## 0.6.0 — 2026-11-27

- Every observed session stop now writes a deterministic fallback checkpoint before the session is treated as idle — preserving the prior objective/progress/decisions/risks, refreshing changed files, recording the stop reason, incrementing the count, staying idempotent per session and never overwriting a newer model checkpoint (`4b25758`, F-067).
- Auto-resume now covers every non-technical stop (context band, early clean stop, context overflow, logical/work failures) under the existing freshness/progress/3-reset/landed gates, while network, provider, auth, resource, funds/quota and user-interrupt stops still hard-pause. A file-backed heartbeat lets `orient` flag an unobserved prior session.

## 0.5.19 — 2026-11-27

- Auto clear-resume now arms at the **checkpoint** band (F-066): the context guard writes `.agents/context-resume.json` when a primary session reaches the 120K checkpoint request level, not only the 160K intervene level. The checkpoint nudge already tells a compliant session to stop at the phase boundary; the marker now exists so the TUI/`agent-harness run` can resume it instead of leaving the work to a manual `/resume`. The existing freshness, checkpoint-progress and reset-cap gates are unchanged.

## 0.5.18 — 2026-11-27

- TUI auto clear-resume now survives a deploy and fires on the context-fill path (F-064): the plugin entry no longer statically imports its decision module (a stale CJS hop made opencode log `plugin operation failed` and never retry, so the marker was never consumed); it evaluates `resume-plan.mjs` through a cache-busted dynamic import on every execution end. A context-window `failed` execution now resumes through the same fresh/progressed/cap gates instead of only `succeeded`, a marker for a background worktree/tab resumes in its own directory without stealing focus, and the guard no longer writes a linked marker when the handoff has no resumable checkpoint.

## 0.5.17 — 2026-11-27

- Session-start `orient` and `orient --brief` now name the active feature's doc chain: they locate `.agents/features/<dir>/` by directory name or the `id` in `meta.json` and render one bounded `docs:` line listing intent/scope/plan/tests present versus missing (or `none` when no feature directory exists), so a cleared session reads the docs instead of globbing for them. (F-063)
- Ported the `audit:prefix` section into `templates/docs/gates.md` so the template and deployed `docs/gates.md` bytes match and the next deploy does not revert it. (`1c9208f`, F-063)
- Tracked the deployed `outline` plugin and library copies so a clean checkout resolves them instead of relying on a locally deployed tree. (`5356c04`, F-059)

## 0.5.16 — 2026-11-27

- Added the `outline` tool for bounded, fence-aware Markdown heading outlines with section line ranges and byte size, plus a pre-read guard for oversized `.agents/**` state documents. The guard can be tuned with `AGENT_GUARD_STATEDOC=0` or `AGENT_STATE_READ_BYTES`. (F-059)

## 0.5.15 — 2026-11-27

- Added `npm run audit:prefix` (`scripts/qa/prefix-audit.js`): it reads the first
  assistant usage of the newest session in the current root and reports the fixed
  session-start floor split into observed tokens, auto-loaded instruction bytes
  and tokens, and the derived system + tool-schema remainder. In this repo the
  floor is 11,238 tokens (9,318 input + 1,920 cache read) and ~71% is system +
  tool schemas, so the next context-economy trim targets the real bucket instead
  of a guess. It degrades to static mode without a store, so CI never depends on
  machine-local data.
- Trimmed the root `AGENTS.md` ~2 KB by pointing already-expanded mechanics at
  `.agents/rules/00-operating.md` / `.agents/rulebook.md`, and lowered the
  `test:prefix` ceiling from 12 KiB to 11 KiB (combined 72,704 -> 71,680 bytes) so
  the detail cannot quietly return to the always-loaded prefix. (F-060)
- Session-start `orient --brief` now names each In-progress row's title, epic, worktree path and branch, and handoff path; the active feature line also includes the row title, with bounded title clipping to keep the brief compact. (F-062)

## 0.5.14 — 2026-11-27

- A feature no longer stops at the context ceiling when the fresh context lands
  in the main checkout. When a primary session in main crosses the limit and
  exactly one recent checkpointed feature exists, the guard records a main
  resume marker; after the session ends, the TUI opens a fresh session in the
  same checkout seeded from the bounded checkpoint. It is one-shot,
  reset-capped, and refuses a stale, ambiguous, landed, or flat checkpoint. It
  also refuses while another live primary session shares the checkout. The
  linked-worktree path is unchanged. (F-061)

## 0.5.13 — 2026-11-27

- Moved the canonical rulebook to `.agents/rulebook.md` and reduced the
  auto-injected `.agents/AGENTS.md` shim, avoiding the ~28 KB (~7.4K-token)
  rulebook on every `.agents/` handoff, plan, or review read. The prefix gate
  now budgets the shim at 1 KiB and the rulebook at 28 KiB (72,704 bytes
  combined), with drift-guard coverage. (`7b9210b`, `2580e95`)

## 0.5.12 — 2026-11-27

- Resuming a large handoff no longer dumps the whole file into a fresh context.
  `checkpoint resume` and the `checkpoint_resume` tool now return a bounded
  (<= 3 KB) excerpt — objective/phase/next action plus a heading outline — and
  `orient` prints the same bounded next action with the top-level sections.
  A handoff that predates the `## Checkpoint` block yields a best-effort
  phase/next excerpt instead of failing or forcing a whole-file read; a truly
  missing handoff still fails loudly. (F-058)

## 0.5.11 — 2026-11-27

- Resuming a work unit no longer loses its checkpoint when the board row points
  at a slug-named handoff (`.agents/handoffs/platform-review-2026-11.md`) or when
  several rows are In progress. Resume now honors the row's declared `Handoff`
  cell, writes through to that same file instead of creating an id-named
  duplicate, and `checkpoint resume` with no feature (or `--list`) prints every
  resumable checkpoint with its phase and next action. `orient` lists each
  In-progress checkpoint instead of reporting `ckpt: none`, and the
  `checkpoint_resume` tool accepts an omitted feature. An explicit empty or
  sentinel `--feature` still fails loudly. (F-056)

## 0.5.10 — 2026-11-27

- TUI auto clear-resume loads again on OpenCode 2.4.2: the plugin's dependency on
  the shared resume decision core is now a true ES module
  (`scripts/qa/run-loop-core.mjs`) instead of the CommonJS runner script. OpenCode's
  TUI loader evaluates the plugin graph as ESM-only, where a CommonJS dependency
  exposes no exports and the whole plugin failed at read time with
  `export 'DEFAULT_MAX_CONTEXT_RESETS' not found`. `scripts/qa/run-loop.js` remains
  a synchronous CommonJS facade for `agent-harness run` and `scripts/finalize.js`,
  so the runner is unchanged. A new `test:quick` guard walks every TUI plugin entry
  and fails on a relative `.js`/`.cjs` import, with a negative fixture proving the
  guard fires. The documented Node floor is now 20.19+, the first release that can
  `require()` an ES module. (F-054)

## 0.5.9 — 2026-11-26

- A TUI session in a feature worktree now resumes itself at the context
  ceiling: when the guard records the crossing and the session finishes its
  execution, a TUI plugin opens and focuses a fresh session seeded from the
  checkpoint instead of waiting for a manual `/resume`. It reuses the runner's
  freshness, checkpoint-progress, and 3-reset gates (a flat checkpoint or a
  spent cap surfaces a toast instead of relaunching), never acts mid-step,
  never relaunches after a failed/interrupted run, and leaves main checkouts on
  the advisory nudge. (F-052)

- The context-resume source-contract test now reads the deployed plugin copies
  from git instead of the working tree, so a locally deployed but uncommitted
  copy can no longer mask a missing commit — the gap that turned b513264's CI red.

- A long feature run no longer stalls at the context ceiling waiting for a manual
  resume: when the guard records that a session in a feature worktree crossed its
  context limit, `agent-harness run` now treats that phase exit as a resumable
  boundary and starts a fresh bounded context from the checkpoint. The marker is
  trusted only when it was written during the phase, belongs to the same feature,
  and the checkpoint actually advanced; a stale or no-progress marker stops the
  run, and consecutive resets are capped (`--max-context-resets`, default 3) so a
  relaunch loop cannot run away. Interactive TUI sessions on main keep the
  advisory nudge and are never relaunched. (F-051)

- Phase 2 turns a red feedback item into bounded triage: one clean rerun is
  recorded, a pass quarantines the flake with a named owner, 14-day expiry, and
  P2 hardening row, while a fail keeps the product classification for diagnosis.
  High-risk work reaches `resolved` only with human approval recording who, when,
  the diff hash, and evidence. `feedback next` emits a bounded reproduce-first
  prompt treating logs as untrusted; `escalate` stores its decision template and
  `prepare` seeds a diagnosis scaffold. `run --feedback` works one eligible item
  in bounded phases and stops at approval; policy defaults are 1 rerun/14 days,
  and `test:feedback` independently re-derives these decisions. (F-050)

## 0.5.8 — 2026-11-26

- The harness now ships the Phase 0 foundation of a closed feedback loop: every
  important failure signal (CI, nightly, UAT, gate, human) can be captured once,
  normalized, deduplicated by signature, classified, and routed by a deterministic
  policy instead of an improvised agent decision. A fix is only `resolved` after
  the original signal is verified green, and recurrence reopens the item at P1.
  `npm run feedback` exposes the CLI, while the new `test:feedback` gate pins the
  policy safety floor, eight-fixture truth table, secret redaction,
  dedupe/reopen, state transitions, and budget rules offline. (F-050)

- The feedback loop now captures the red signals automatically instead of waiting
  for someone to file them: a failed landed CI run in `ship`, a red nightly cycle,
  and UAT/gate failures all normalize into one ledger item, dedupe by signature,
  and plan exactly one board row (`add` new, `link` known, `reopen` archived).
  Harness-side breakage stays off the product board as its own ops row, while a
  product nightly journey links to the row the nightly reconcile already owns.
  `orient` prints a bounded feedback inbox line (open items, mode, oldest age) and
  degrades to `unavailable` when the ledger or capture script is absent; the
  `test:feedback` gate now also pins the CI/nightly adapters and the one-row board
  plan. (F-050)

- Phase 2 turns a red feedback item into bounded triage: one clean rerun is
  recorded, a pass quarantines the flake with a named owner, 14-day expiry, and
  P2 hardening row, while a fail keeps the product classification for diagnosis.
  High-risk work reaches `resolved` only with human approval recording who, when,
  the diff hash, and evidence. `feedback next` emits a bounded reproduce-first
  prompt treating logs as untrusted; `escalate` stores its decision template and
  `prepare` seeds a diagnosis scaffold. `run --feedback` works one eligible item
  in bounded phases and stops at approval; policy defaults are 1 rerun/14 days,
  and `test:feedback` independently re-derives these decisions. (F-050)

## 0.5.6 — 2026-11-25

- Resuming or checkpointing a work unit now accepts lowercase and separator-variant
  feature ids without losing the canonical handoff: checkpoint, orient, finalize,
  and backlog share one resolver, find handoffs in the feature worktree, current
  checkout, or main checkout, and offer near-match suggestions when a lookup
  misses. Readiness output now gives the real session-move command and avoids
  claiming to proceed when the session is rooted in the wrong tree or the feature
  id is only inferred from the board; the new regression coverage runs in
  `test:quick`. (F-046)

- The freshness badge test no longer depends on the wall clock: it pins the
  F-038 verdict timestamp, so a run that crosses midnight cannot flip the
  assertion. (F-039, `53bd9e3`)

- The freshness activity test no longer drives its plugin spawn against the
  developer's real project registry. That spawn lacked `XDG_STATE_HOME`, so its
  startup sweep stamped real checkouts with the fixture version `9.9.9`; it
  repolluted LibraryOS after a service restart. The spawn now owns a temp state
  root. (F-049)

- A harness release published while a project session is open is now applied on
  the next request instead of waiting for a new session or a restart. The
  freshness plugin re-evaluates at most once per 15-minute window
  (`AGENT_HARNESS_RECHECK_MS` overrides it), which also backs off a genuine
  refusal. (F-048)

- A sweep-discovered harness update now reads `⚠update pending` (footer badge)
  and `(update pending)` (`orient`) instead of `⚠update blocked`: the startup
  sweep never applies an update, so "pending" is the truthful state. The
  freshness F-035 test now isolates `XDG_STATE_HOME`/`XDG_CACHE_HOME` and
  asserts the real project registry is untouched — it had registered its
  `/tmp/harness-update-*` fixtures in the machine registry and stamped real
  checkouts with a fake `latest: 9.9.9`, pinning LibraryOS on `⚠update blocked`
  after the test process was gone. (F-047)

## 0.5.5 — 2026-11-25

- A `restart-needed` badge can no longer be pinned by an older opencode process.
  One checkout may be served by several processes (the shared background service
  plus per-client stdio/ACP servers), so the newest live process now owns the
  tree's verdict: an older process can no longer rewrite it, and verdict
  provenance includes the writer's `/proc` boot id + process start time so pid
  reuse is not mistaken for a live writer. A client that loaded the deployed
  build ignores a verdict written before it started. Restart advice now names the
  V2 command `opencode service restart` and explains that restarting the TUI
  alone reloads nothing. LibraryOS had stayed on `v0.5.1 -> v0.5.4 ↻restart`
  after a restart because a stale ACP server held the tree's verdict. (F-039)

## 0.5.4 — 2026-11-25

- The harness update state is now truthful and self-healing, so "deployed" and
  "running" are never confused again. A successful `update` records
  `restart-needed` (deployed = new build, active = the build the running service
  still holds, latest = new) instead of claiming `current`: the footer badge and
  `orient` say a restart is pending until the service actually reloads. A
  `blocked` verdict now survives the updater process exiting — it is cleared only
  by a later deploy or a newer write — so a checkout the updater cannot refresh
  keeps showing why. Readers normalize the legacy `refreshed` state, and the
  update probe is persisted to `.serve/harness-update.json` (schema
  `harness-update/1`, atomic, re-reads the deployed version at write time) with a
  bounded registry plus a refresh-only startup sweep. `doctor` now tells the whole
  story in three lines: `update probe` (latest, when, which source answered),
  `freshness verdict` (status, first cause line, exact next command) and
  `global plugin` (symlink target vs the bundled source — the one failure a
  project cannot self-heal). EOL-only differences (a `git` `eol=crlf` checkout of
  an LF template) no longer count as hand-edits that fail `update` closed, while a
  real content edit still does. (F-045)

## 0.5.3 — 2026-11-25

- A refused or failed harness auto-update is now visible instead of silent: the
  footer badge renders the freshness plugin's `blocked` verdict (`⚠update failed`
  / `⚠update blocked`), and `orient` says `harness 0.5.1 (update failed)`, so a
  checkout the updater cannot refresh no longer advertises its stale version as
  current. The update probe also compares the machine's local harness checkout
  (`AGENT_HARNESS_HOME`, default `~/develop/agent-harness`) with the registry, so
  a dev machine that leads npm shows `↑0.5.3` instead of treating the older
  published release as latest. A blocked verdict keeps the first lines of the
  updater's error (the cause) instead of only the tail of the stack. Reported
  case: LibraryOS stayed on 0.5.1 with no indicator because two mobile-e2e fixes
  were hand-edited in the project and `update` failed closed. (F-044)
- The F-331 mobile-e2e APK-cache fixes now ship in the templates: `build-apk.sh`
  verifies the APK's embedded `EXPO_PUBLIC_API_URL` before reusing a cached or
  overlaid artifact (and deletes the stale generated bundle tree before Gradle),
  and `apk-cache.js` bumps the bundle key to v2 so a poisoned v1 entry is never
  reused. Those hand-edits had blocked LibraryOS's harness update.

## 0.5.2 — 2026-11-25

- The harness version badge and `orient` now name the build the running service
  actually loaded when a restart is pending, instead of printing only the
  deployed `.harness.json` version. A stale service now reads
  `harness v0.4.18 → v0.5.1 ↻restart` (and `orient` says
  `harness 0.4.18 → 0.5.1 (restart needed)`); when the loaded build cannot be
  established the old `↻restart` marker remains and no version is invented.
  The freshness verdict now records `active`, recovered from `.harness.json`
  at service start via git history. Reported case: service loaded 0.4.18 at
  14:59Z, 0.5.1 was written at 15:12Z, and the footer advertised 0.5.1 as if it
  were running. (F-043)
- The falsifier drift guard now compares the deployed persona against the
  template rendered with the project name, as `init`/`update` do, instead of the
  raw `{{PROJECT_NAME}}` placeholder. The 0.5.1 self-deploy legitimately
  rendered the placeholder and turned CI red. (F-043)

## 0.5.1 — 2026-11-25

- `agent-harness update` no longer stops at the locally-modified-file guard in
  the harness's own checkout. The 0.5.0 diagnosis-gate documentation landed in
  the deployed `docs/gates.md` but not in `templates/docs/gates.md`, so every
  self-update saw a "hand-edited" harness file, refused to write, and the
  repo's version badge stayed on 0.4.19. The template now carries the
  `test:diagnosis` section, so the deployed copy is identical and the update
  proceeds. Reported case: 0.5.0 published, service restarted, badge still
  stale in both the harness repo and LibraryOS.

## 0.5.0 — 2026-11-25

- Declared bug, incident, and fix work now needs a checked diagnosis before it can finalize: two candidate causes with discriminating tests, ruled-out causes, independent falsification, and a red-before/green-after oracle. (F-040)
- A read-only `falsifier` persona plus the `/diagnose` command and skill challenge the cause before code changes; unknown-cause work routes to at least T2 and pays the new gate. (F-040)
- `npm run test:diagnosis` validates the artifact, supports one-release warn mode with `AGENT_HARNESS_DIAGNOSIS=warn`, never blocks legacy features without `meta.json`, and honors `requiresDiagnosis: false` as the deliberate opt-out. (F-040)
- Bug, incident, and fix QA plans now carry an `## Outcome oracle` covering the reported symptom, before red, after green, command, environment, and independent owner. (F-040)
- `orient` and `checkpoint resume` surface diagnosis status, confidence, staleness, and open questions. (F-040)
- [`docs/harness-lifecycle.md`](docs/harness-lifecycle.md) describes the inquiry loop end to end. (F-040)
- The harness's own CI runs the diagnosis gate from its template source, because `/scripts` is generated and gitignored in this repository. (F-040)

## 0.4.19 — 2026-11-25

- A `restart-needed` verdict can no longer outlive the deploy or process it
  describes. Every verdict now records the writing process (`pid`, `startedAt`),
  and the footer badge renders `↻restart` only while the verdict still matches
  the checkout: its `have` equals the deployed `.harness.json` version, its
  `wrote` is not older than the current `.harness.json` write, and the writer is
  still alive. The badge also resolves its checkout directory on each render.
  Reported case: a verdict written for 0.4.17 at 12:33Z survived the 0.4.18
  deploy (13:01Z) and the service restart (13:35Z), so the footer read
  `harness v0.4.18 ↻restart` indefinitely with no session activity to re-evaluate
  it. Legacy verdicts without provenance still pass the version/deploy checks.
  (F-038)

## 0.4.18 — 2026-11-25

- A harness update that only rewrote deployment metadata (`.harness.json`) no
  longer blocks a resumed session or claims the running plugins are old: the
  freshness plugin now checks whether anything opencode loads at startup
  (`opencode.json`, `AGENTS.md`, `.opencode/**`) actually changed after the
  process started, and a real change is advisory ("continue now, restart when
  convenient") instead of a "do NOT begin work yet" gate. Reported case:
  0.4.16 -> 0.4.17 auto-committed mid-session, the badge read 0.4.17, and the
  agent refused to resume over a restart that would have changed nothing. (F-036)
- The context-guard session brief is revalidated against the tree before it is
  re-injected: if HEAD or the deployed harness version moved after the snapshot
  was collected (a harness update landing seconds later), the stale brief is
  dropped and re-collected instead of telling the agent an old version while the
  TUI badge reads the new one. (F-036)

## 0.4.17 — 2026-11-25

- A `restart-needed` harness verdict no longer outlives the opencode service
  restart that resolved it. A session survives a service restart but never
  re-fires `session.created`, so the global `harness-freshness` plugin now
  re-evaluates once per session on its first activity (the event stream and the
  context hook): the stale verdict is replaced, the `↻restart` footer badge
  clears, and a real block surfaces on the next turn. The restart advice says
  "restart the opencode service (the server process, not just the TUI)" — the
  old "restart opencode" wording sent the user to the TUI twice. (F-035)

## 0.4.16 — 2026-11-25

- The global `harness-freshness` plugin resolves a session's project tree from
  the event's top-level `location.directory` (opencode 2.4 moved it out of
  `event.data`), then `data.location`, then the server cwd. A LibraryOS session
  previously fell back to the server cwd (`$HOME`), found no git tree, and
  skipped every project — so `0.4.15` was never surfaced there. A drift guard
  pins the fallback order. (F-034)

## 0.4.15 — 2026-11-25

- The gate reference now states the release rule the suite already enforces: a
  change under `bin/` or `templates/` must bump `package.json` in the same
  commit, on top of the CHANGELOG line.

## 0.4.14 — 2026-11-24

- The harness update badge can no longer lag a release behind a cached verdict.
  The detached probe re-reads the registry on every new, cleared, or compacted
  session (`session.created` + `session.compaction.ended`) and now probes by
  default instead of honouring a 24h TTL (`--max-age <ms>` is the opt-in
  throttle); the TUI badge re-reads the deployed version and the update/restart
  verdicts on every render. A project can no longer show `0.4.10 ↑0.4.11` while
  `0.4.13` is already published. (F-023 follow-up)

## 0.4.13 — 2026-11-24

- The global `harness-freshness` plugin now closes the gap that left an active
  project on an older harness: a release that exists only in the npm registry is
  applied through `npx --yes opencode-agent-harness@<latest> update` instead of
  being advisory-only, a cleared/compacted session re-checks the tree (not just
  `session.created`), and a successful apply injects a one-shot "restart
  opencode" notice because the running process still holds the previous plugins.
  Unsafe trees — stale project main, diverged branch, overlapping local changes,
  an in-flight merge/rebase, a failed update — are still blocked, never mutated.
  (F-030)

## 0.4.12 — 2026-11-24

- `/resume <id>` now orients on the named feature: the command forwards its id
  to `orient --feature`, an explicit id outranks the board's In-progress row,
  and feature inference prefers the checkout (directory/branch) before the
  board. A board-inferred feature is labelled `pass --feature <id> to override`
  in both the full and brief output. (F-029)

## 0.4.11 — 2026-11-24

- Landing a task can no longer sweep another live session's uncommitted work
  into the commit. When a shared checkout holds a second live session,
  `finalize` now aborts before it archives or stages anything unless every dirty
  path is this feature's own tail or a declared ownership glob; staging itself
  switches from a blanket sweep to that explicit allowlist. `backlog owns <id>
  --files …` declares the globs, and `--include-blocked` remains the deliberate
  override. (F-028)
- The governance gate now validates the handoffs that are actually in the push
  (the git index) instead of every handoff on disk: a stale untracked draft
  warns and no longer blocks a landing, while an invalid handoff that is staged
  still fails. (F-028)
- Harness CI no longer writes LibraryOS `main`: the auto-update publishes the
  update commit to `refs/heads/harness/auto-update` and leaves integration to a
  human, so a concurrent harness write cannot race LibraryOS's own landings.
  (F-028)

## 0.4.10 — 2026-11-24

- Persona dispatch now preflights the model pin, write scope, and working tree,
  then assembles a six-field task spec before work starts.
- `orient` makes the cost lane visible, while the T0–T3 policy matches dispatch
  effort to risk instead of defaulting every change to the same fan-out.
- Finalize derives a readable `persona -> model -> status` dispatch log, and
  `doctor` plus the context guard add advisory checks and first-edit guidance.
  (F-025)

## 0.4.9 — 2026-11-24

- The TUI harness badge now appends `↻restart` when the global
  `harness-freshness` verdict is `restart-needed`: the deployed `.harness.json`
  is current but the running opencode server predates the last write, so the
  footer no longer reads as if the new server-side harness were already active.
  The badge reads `.serve/harness-freshness.json` best-effort (missing or
  malformed = no marker) and keeps the warning colour. (F-027, H-44)
- A finished feature worktree now cleans itself up again under OpenCode V2:
  `ship` asks `worktree-prune` to remove the landed checkout from inside that
  checkout, and `--self` accepts the caller's cwd as ownership proof when the
  lease pid is not an ancestor (V2 runs tool bash under a pty helper that is a
  sibling of `opencode serve`; every session also shares the server pid, so
  ancestry cannot name the caller). Merged, clean worktrees no longer survive
  finalize and pile up for manual housekeeping. (F-026)

## 0.4.8 — 2026-11-24

- Persona `description:` lines are now decision contracts — `Use when <trigger>
  — returns <artifact>. Skip for <anti-trigger>. Writes: <globs>` (or `Reads
  only`) — so the main agent sees what a dispatch returns, what it costs in
  scope, and when not to use it at the moment it chooses. A new drift guard
  (`tests/dispatch-contract.test.js`, wired into `npm test`) fails a description
  that loses a decision field, grows past the schema-cost budget, drops the
  output-contract marker, or drifts between `templates/` and the deployed copy.
  (F-024)

## 0.4.7 — 2026-11-24

- A harness-provisioned session now tells you when the harness itself is stale,
  like opencode's own "Update available" notice: a cached probe (24 h, detached
  at session start) compares the deployed `.harness.json` version with the
  registry's latest and a local harness checkout, and the `orient` brief, the
  TUI version badge (`harness v0.4.4 ↑0.5.0`), and `doctor` point at
  `npx opencode-agent-harness@latest update` (then restart opencode). The global
  `harness-freshness` plugin reports the registry path as advisory — it never
  deploys a registry release on its own. Offline, disabled
  (`AGENT_HARNESS_NO_UPDATE_CHECK=1`), current, and source-ahead checkout states
  stay silent. (F-023)

## 0.4.6 — 2026-11-23

- Archiving a shipped feature from inside its own worktree now resolves the
  recorded worktree path against the main checkout instead of the feature
  checkout. `finalize` no longer leaves the worktree behind with a misleading
  `fatal: .../.worktrees/<repo>/.worktrees/<repo>/<id> is not a working tree`,
  and the live session pointer stays put until the landing session prunes it.
  (F-020)

## 0.4.5 — 2026-11-23

- A session moved with `session_move` no longer leaves a GHOST lease in the
  checkout it left: the guard plugin reconciles its lease against the store's
  `session_v2.directory` (60 s TTL) and retires the old tree's lease/pointer,
  `session.deleted` clears this tree regardless of the event's location, and
  `worktree-prune` retires foreign leases before reading the live view so a
  moved session no longer blocks pruning its old worktree. (F-021)

## 0.4.4 — 2026-11-23

- Finalize now carries handoffs written in the shared checkout into the landing
  commit, moves untracked handoffs out of the way of fast-forwarding, and reports
  other sessions' orphaned handoffs without committing them. (F-019)

## 0.4.3 — 2026-11-21

- `update` now recognises an unmodified previous-release root `AGENTS.md` that
  carries the tool-owned `next dev` marker block: the preflight compares the
  manifest checksum against the harness-owned content (block and trailing
  newline normalised), not raw bytes, so a release that changes `AGENTS.md` no
  longer fails closed as a project hand-edit. This blocked every automatic
  deploy to LibraryOS after 0.4.0. (F-022)

## 0.4.2 — 2026-11-21

- Native OpenCode worktrees now share the harness's sibling container: the
  managed `opencode.json` sets `worktree.directory` to `../.worktrees/<repo>`
  (add-only; a project's own destination wins), so a TUI or
  `opencode run --worktree` checkout no longer lands under the data directory
  the edit policy denies. Feature isolation stays on `git worktree` (named
  branch + board/handoff bookkeeping); the deliberate divergence is recorded in
  ADR 0002. (F-015)

## 0.4.1 — 2026-11-21

- Guard/session tool classifiers now cover the OpenCode 2.3.2 built-in set:
  `todowrite`/`todo` and `skill` repeats are loop-exempt, while `artifact`,
  `automation`, and `image-generate` count as material work and end the recon
  orientation prologue. A drift-guard test pins a deliberate intent for every
  effective built-in name. (F-014)

- The always-loaded `AGENTS.md` budget now fails before landing instead of only
  in CI: `test:prefix` runs in the ship/pre-push process battery, the ceiling has
  ~550 bytes of deliberate headroom (12 KiB, up from 11 KiB), and the file
  documents the trim-first / ask-the-user-before-raising path. The repo's own
  `test:quick` is defined so the quick phase is never silently empty. (F-018)

## 0.4.0 — 2026-11-21

- Added a hard-deny policy layer for credential paths, harness config/store
  self-modification, and MCP availability; MCP now requires explicit per-server
  opt-in. Policy merging is managed-first/project-appended with duplicate
  removal and legacy `experimental.policies` migration, while `update` and
  `doctor` warn about existing servers that remain denied; `test:opencode-compat`
  detects drift in the managed credential/MCP denies. (F-013)

- Trimmed the managed-MCP bullet in `AGENTS.md` back inside the always-loaded
  `test:prefix` size budget after the F-013 wording pushed it over (both
  clean-deploy prefix tests were red on CI). (F-013)

- The OpenCode todo panel works end-to-end again: `templates/opencode.json`
  enables `experimental.todo: true` (V2 gates the built-in `todowrite` behind it,
  default false), and `mergeOpencodeJson` deep-merges the `experimental` block so
  a project keeps its own flags while `todo` stays harness-managed. A new
  `test:opencode-compat` gate (wired into the process gates + `doctor`) fails a
  deploy that drifts to V1 — wrong runtime major, a missing/disabled
  `experimental.todo`, a leftover V1 config key (`small_model`/`agent`/
  `permission`/`tools`), a V1 plugin package/envelope, or the legacy
  `.opencode/tools`/`opencode/command` layout. The todo guard tightens to
  3/2 material calls, flags a list with open items but no `in_progress`
  (`nocurrent`), and stays silent when the project disables the capability.
  (F-005)

- OpenCode 2.3.2 compatibility scan: `docs/opencode-v2.3-compat-scan.md` audits
  every harness surface against the installed `2.3.2` binary and the published
  `@opencode/*@2.3.2` types. Verified live: all 11 harness plugins load, the
  pinned tool/session hooks and event payloads still match, `experimental.todo`
  still exists, and `session_v2` + `session_message` are still in the store.
  Filed the deltas as rows: managed `policies` hard-denies (P2), guard
  classifiers for the 2.3.2 built-in tool set (P3), native worktree alignment
  (P3), and the new `plugin`/`stats` CLI + stats-oracle follow-ups (P4). (F-006)

## 0.3.16 — 2026-11-21

- A harness-provisioned repo now shows its deployed harness version as a
  constant TUI badge (`harness v0.3.16`): in the home footer beside opencode's
  own version, and in the session prompt footer beside the model indicator. It
  reads the version from `.harness.json`, so it tracks `agent-harness update`,
  and renders nothing in repos that are not harness-provisioned. (F-012)

## 0.3.15 — 2026-11-21

- The Release workflow pins npm 11 instead of `npm@latest`: npm 12 changed
  `npm pack --json` output (an empty array) and broke `test:pack` before the
  publish step, so auto-releases failed before npm trusted publishing could
  run. npm 11 keeps OIDC publishing while the pack gate passes. (F-011)

## 0.3.14 — 2026-11-21

- Version bumps now reach npm automatically: after a green `main` CI run,
  `.github/workflows/auto-tag.yml` creates the missing `v<package.json version>`
  tag and dispatches `release.yml` (which gains `workflow_dispatch`). The release
  publishes with npm trusted publishing (OIDC), so no long-lived `NPM_TOKEN` is
  stored. A tag pushed with the workflow token cannot trigger another workflow,
  hence the explicit dispatch. (F-010)

## 0.3.13 — 2026-11-21

- Every green `CI` run on `main` now redeploys the harness into LibraryOS
  (`.github/workflows/deploy-libraryos.yml`): it checks out the CI-tested
  commit plus `dombaras/LibraryOS`, runs `agent-harness update` against it, and
  lets the updater commit/push the `chore(harness)` release. A write-scoped
  deploy key is stored as `LIBRARYOS_DEPLOY_KEY`; `update` is idempotent, so a
  landing that changes no harness file commits nothing. This closes the gap
  that left LibraryOS at v0.3.8 while the harness was v0.3.12. (F-009)

## 0.3.12 — 2026-11-21

- `backlog sync` no longer refuses a behind-only checkout just because an
  unrelated tracked file is dirty. It attempts the fast-forward and lets git
  protect the dirty file: unrelated edits are carried across, and only a file
  the landing would overwrite fails closed (with git's own error line). This
  previously stranded `main` one commit behind on an uncommitted config toggle
  the landing never touched. (F-008)
- Removed the accidentally tracked `node_modules` symlink from the release
  tree. (`7049179`)

## 0.3.11 — 2026-11-21

- Archiving a row from a linked feature worktree no longer writes that
  worktree's inherited board snapshot. The archive exception now applies only to
  a row the branch itself claimed (In progress), so a subsumed Open row is
  archived on the canonical board. Previously such an archive stranded in the
  feature checkout after its branch had already landed and had to be redone by
  hand from main. (F-007)

## 0.3.10 — 2026-11-21

- Board publishing no longer aborts on the gitignored (but tracked)
  `.agents/memory/owned-files.md`: `publishBoard` force-stages its explicit
  tracked extras, and every add/commit/push failure carries git's first error
  line. `backlog.js` prints that detail and whether the change is committed or
  only in the working tree, instead of a fixed "remote unreachable" note that
  masked local git failures for weeks. (F-004)
- `test:docs` skips link-shaped inline code spans (an API example such as
  ``plugin["tool.execute.before"](...)`` is not a markdown link), and
  `test:backlog` no longer counts `templates/BACKLOG.md` as a stray board, so
  both gates run green and can be enforced instead of rotting. (F-004)

## 0.3.9 — 2026-11-21

- `update` adopts harness-owned files whose working bytes already match the
  release but are still uncommitted against HEAD. A deploy that wrote a file
  but skipped it in its `chore(harness)` commit no longer leaves invisible
  drift: `.harness.json` records the worktree hash, so every later update saw
  "unchanged" and nothing was ever committed (the LibraryOS 0.3.8 case —
  `scripts/board-service.sh`, `finalize.js`, `qa/run-gates.js`, `wsl-tune.sh`
  needed a manual commit). The adopted files join the harness commit; a path
  whose staged bytes belong to another session is left in the index untouched.

## 0.3.8 — 2026-11-21

- `check-flows.js` no longer rejects a valid journey matrix: a `*TestID` prop
  that is forwarded resolves to the element's `testID` at runtime, so only a
  literal-free or unknown target is a violation; `runFlow: file:` includes are
  validated recursively — a missing file, an escape outside `flows/`, or an
  include cycle is reported against the journey instead of failing later as a
  Maestro timeout. Ported byte-for-byte from LibraryOS's project-proven copy so
  it has an upstream release identity. (03f3013)

## 0.3.7 — 2026-11-21

- `update` refuses to deploy from an uncommitted `templates/` tree and refuses
  `--no-commit` for a real deploy, so a release can never land downstream as
  untracked project WIP (the 2026-11-20 LibraryOS 0.3.6 incident). `--dry-run`
  previews; `--allow-dirty-templates` is the deliberate harness-development
  override. (0b97dc3)
- `wsl-tune` resolves the node binary instead of assuming PATH, because sudo
  resets it to the secure_path: a user-local node (nvm/volta/fnm/~/.local/bin)
  no longer makes the `.wslconfig` merge die with a bare
  `node: command not found` after the root tunables landed; under sudo the
  merge runs as the invoking user, and a failed merge is reported as one.
  (aa22740)
- The board-service systemd unit pins the generating node's directory in
  `PATH`: systemd --user's default PATH omits user-level Node installs, so
  `next`'s `#!/usr/bin/env node` shebang made the service restart-loop with
  exit 127. (5c4516b)

## 0.3.6 — 2026-11-20

- Finalization now closes the loop instead of reporting drift. `finalize` stages
  its tail with `git add -u` + explicit untracked adds, refusing generated paths,
  symlinks, other features' handoffs, and a stray worktree `BACKLOG.md` when the
  board service owns the board (the `git add -A` sweep had committed a
  `prisma/generated` symlink and could commit another session's work); after
  landing it fast-forwards a clean main checkout and prints the remaining
  close-out actions. NEW `scripts/qa/worktree-hygiene.js` reports main-checkout
  drift + merged/clean leftover worktrees, and `test:worktrees`
  (`scripts/qa/check-worktrees.js`, wired into the `process` gate phase and
  skipped on CI) fails when a landing left either behind.
- `update` no longer fails closed on the root `AGENTS.md` because `next dev`
  appended its `<!-- BEGIN:nextjs-agent-rules -->` block: the drift check and the
  deploy write now compare the harness-owned content with that tool-owned block
  stripped, so a marker-only difference is neither a hand-edit nor a rewrite
  (which previously made `next dev` re-append the block on the next run). A real
  edit to the harness-owned part is still refused. (F-349)
- The worktree-hygiene guard scripts (`scripts/qa/worktree-hygiene.js`,
  `scripts/qa/check-worktrees.js`) are committed at the repo root even though
  `/scripts` is gitignored, so a fresh clone gets `test:worktrees` instead of
  silently running nothing. (b68e1bc)

## 0.3.5 — 2026-11-20

- Shipped the `.agents/reviews/` scaffolding for review deliverables (ebe9dd8).
- Trimmed the canonical rulebook (`templates/.agents/AGENTS.md`) from ~47 KB to
  ~27 KB by removing the operating mechanics that duplicate the always-on root
  `AGENTS.md` and `.agents/rules/00-operating.md` (dispatch economics, retry/gate
  discipline, context budget, capacity guards, finalize/reporting). The rulebook
  now carries the durable standards and points at the summary for mechanics;
  test-pinned rules and every section number are preserved.
- Lowered the `test:prefix` size budget for the rulebook (48 -> 28 KiB) and the
  combined harness-owned ceiling (87 -> 69 KiB), so the dedupe is locked in and
  the prefix cannot silently regrow.

## 0.3.4 — 2026-11-20

- Added a durable per-project backend pin: `.harness.json`
  `"board": { ..., "backend": "file" }` keeps a project on the legacy file board
  without relying on a shell export (useful when the service is not provisioned
  on that machine). `backend: "service"` pins the service; `BACKLOG_BACKEND`
  remains the per-environment override, and `--root` still forces file mode for
  migration/tests. The pin survives `update` because `.harness.json` merges
  project fields.

## 0.3.3 — 2026-11-20

- Refined worktree archive routing: a row already in the worktree's board
  snapshot still archives there and rides the feature branch (finalize
  semantics), while a row captured after the branch was cut exists only on main
  and now archives on main instead of failing with "no row in BACKLOG.md".

## 0.3.2 — 2026-11-20

- Board capture/claim/read commands are project-scoped, never checkout-scoped.
  A `backlog` run inside a linked feature worktree now resolves to the shared
  board service — or, in legacy file mode, to the MAIN checkout's board — so a
  row captured mid-feature (the LibraryOS Next.js security finding filed in an
  f-002 worktree) reaches the main board immediately instead of a private
  worktree copy. In legacy file mode, `archive` of a row already in the
  worktree's snapshot rides the feature branch, so a failed `ship` cannot mark
  unlanded work done on main; a row captured after the branch was cut has no
  local copy, so its archive resolves to main (finalize no longer fails with
  "no row").
- A project that declares `board.url` in `.harness.json` now treats the service
  as mandatory: a missing token fails loudly with an actionable message instead
  of silently falling back to a checkout-local `BACKLOG.md`. The legacy file
  board remains available only through explicit `BACKLOG_BACKEND=file` or
  `--root`.
- The board client also reads the installed
  `~/.config/agent-harness/board.env`, so an opencode server launched outside the
  shell hook (systemd/desktop/resumed session) still reaches the service.
- Tests: a linked worktree mutation/read targets main and leaves the worktree
  copy untouched; a declared-service/no-token project writes no local row; the
  `board.env` token fallback is covered.

## 0.3.1 — 2026-11-17

- Added an `sdlc` bundle profile: the process/quality harness only (personas,
  rules, skills, memory, backlog, context/token discipline, and the process
  gates) without deploy, CI, host-tuning, mobile-E2E, or the board service.
  Like `core`, its bundle is a single-commit snapshot.
- The `sdlc` archive carries a `profile.json`; `init`/`update` read it and wire
  only the npm scripts whose files actually ship, so a process-only checkout has
  no dead `ship`/`nightly`/`serve` entries. No `profile.json` still means the
  full harness.
- Kept the shared libraries that the retained features import
  (`capacity-lib.js` for the context guard/`orient`, `merge-backlog.js` for the
  board merge driver) in the `sdlc` archive.

## 0.3.0 — 2026-11-17

- Added `npm run bundle` (`tools/make-release-bundle.mjs`) for closed /
  air-gapped handovers: a source zip, a git bundle, `MANIFEST.json`
  (commit + per-file SHA-256), `REVIEW-NOTES.md`, and `SHA256SUMS`.
- Added a `core` bundle profile that drops the host-tuning installers
  (WSL sysctls, tmpfs, GPU, nightly timer), the mobile-E2E tier, and the global
  freshness plugin; its bundle is a single-commit snapshot so excluded files are
  not carried in history.
- `tools/` is repo tooling only — not shipped in the npm package and not
  deployed by `init`.

## 0.2.0 — 2026-11-16

First public release under the `opencode-agent-harness` name.

- Renamed the package from `@dombaras/agent-harness` to `opencode-agent-harness`
  (the CLI binary remains `agent-harness`).
- `init` no longer commits or pushes by default; pass `--commit` / `--push`.
  `update` keeps its auto-commit behaviour.
- `init` refuses to overwrite a pre-existing `AGENTS.md` it did not create;
  `--accept-harness` overwrites deliberately after backing the file up under
  `.harness-backup/`. Pre-existing untracked harness files are backed up before
  any overwrite.
- Added `repository`, `homepage`, `bugs`, `author`, and public-package keywords;
  Node engine raised to `>=20`.
- Added a packed-tarball smoke test (`npm run test:pack`), a `prepublishOnly`
  gate, and a tag-driven release workflow.
- Default model routing is unchanged (`opencode-go/*`).

## 0.1.21 — 2026-09-04

Last release under the previous name, `@dombaras/agent-harness`.
