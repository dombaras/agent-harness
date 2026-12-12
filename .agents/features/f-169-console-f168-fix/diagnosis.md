# F-169 — diagnosis

status: confirmed
symptom: console-f168-broken-500-and-ui-bugs
confidence: high
owner: services/board/src/components/console/agent-loop + scripts/board-service.sh
falsifier: agy:e8c5a951-886f-4595-a71f-c5129911dbd7

## Observed vs expected

- Observed: Opening `/console?view=loop` on the live `agent-board.service` (`http://127.0.0.1:3021/console`) renders unstyled raw HTML with only the top-left buttons (`Board`, `Testing`, `Agent loop`, `Switch token`) and a completely blank body. Both `/_next/static/chunks/1i8wjsipw2dlh.css` and `/_next/static/chunks/0-b1s2fxh_h8v.js` return HTTP 500 Internal Server Error, and `/api/console/agent-loop` still returns the pre-F-168 response without `heal`. In addition, code + real-data review of F-168 (`31970a0`) revealed secondary defects in the Dev/Heal console code itself: `AgentLoopPanel` crashes if `data.heal` is absent and double-counts queued jobs in `devCount`; `buildHealView` buckets `detected`/`reopened`/`verified` under `"attempting"` ("In repair"), ignores explicit `item.board_row`, and misses `ok`/`verification.ok` on real `heal-act.js` attempt objects; `labels.ts` `rowOrigin` diverges from `factoryOriginOf` by dropping `[heal:<src>:<sig8>]` bracket id reconstruction; `buildFactoryView` drops heal/feedback origin on non-Intake jobs and false-matches `[heal]` human features; `.c-list > li` overrides `.c-heal-ready-item`; unbounded Intake/Heal lists stretch station/stage grids; `PipelineRail` places `<span>` directly inside `<ol>`; and `FeedbackControls` styles `feedback-unkill` as destructive.
- Expected: `/console?view=loop` loads all CSS/JS chunks with HTTP 200, serves the F-168 Software factory Dev/Heal UI and `heal` API payload cleanly, counts Dev/Heal items accurately, preserves heal/feedback origin across stations, renders valid accessible HTML/CSS, and has a single safe `board-service.sh rebuild` path to rebuild and restart the live service without stranding stale chunks.
- Reported by / evidence pointer: User report ("opencode agent just finished a redesign of the agentic loop consol (software factory). it's broken. please review what was done in f-168 and fix this"); reproduced via live HTTP probes on `http://127.0.0.1:3021` and headless Edge screenshot `broken-3021.png`.

## Evidence

| # | Evidence | Source (file:line / command / log) | Supports |
|---|---|---|---|
| 1 | `agent-board.service` PID 143078 running `next start -p 3021` since `Sat 2026-12-12 08:43:29 IST` (13h before F-168 `31970a0` at 21:50:02); unit `WorkingDirectory` and `/proc/143078/cwd` both resolve to `/home/ronen/develop/agent-harness/services/board`, and main checkout `HEAD` is converged at `31970a0` (`origin/main`) | `systemctl --user status agent-board.service`; `systemctl --user cat agent-board.service`; `readlink -f /proc/143078/cwd`; `git rev-parse HEAD origin/main`; `git show --stat 31970a0` | Candidate 1 (stale running server after `next build` replaced `.next/` in the same tree) |
| 2 | Live `http://127.0.0.1:3021/console?view=loop` HTML contains old `"Agent loop"` (not `"Software factory"`) and requests `/_next/static/chunks/1i8wjsipw2dlh.css` and `/_next/static/chunks/0-b1s2fxh_h8v.js`, both returning HTTP 500; live `/api/console/agent-loop` returns `hasHeal: false` | Live HTTP probe on `127.0.0.1:3021` + headless Edge capture `broken-3021.png` | Candidate 1 (confirmed) |
| 3 | Starting a fresh `next start -p 3099` against the exact same `services/board/.next` serves `"Software factory"`, HTTP 200 on all 9 assets (`0oqq5kz-03l7a.css`, `0c0f9ncxk1nc3.js`, etc.), and `hasHeal: true` | Smoke test on `127.0.0.1:3099` with `BOARD_CONSOLE_LOCAL=1` | Candidate 1 (confirmed); refutes Candidate 2 (broken build output) |
| 4 | F-168 handoff confirms `next build` ran in `services/board/` without restarting `agent-board.service` and no browser check ran | `.agents/handoffs/F-168.md:16,31` | Candidate 1 |
| 5 | Code + real LibraryOS data (`42` heal items, `17` intake rows, `2` factory jobs) expose secondary F-168 defects: `activeCount + queuedCount` double-counts queued jobs (`AgentLoopPanel.tsx:170` vs `agent-loop.ts:564,571-572`); `healStageOf` maps `verified`/`detected`/`reopened` to `"attempting"` (`agent-loop.ts:811-817` vs `scripts/qa/heal-lib.js:STATES`); `buildHealView` ignores explicit `item.board_row` (`scripts/qa/heal-lib.js:407`); `attemptSummary` ignores `ok`/`verification.ok` written by `scripts/qa/heal-act.js:526,592` (`agent-loop.ts:819-828`; observed on live LibraryOS item `heal-ci-3e7e8877`); `rowOrigin` omits bracket healId (`labels.ts:132-138`); `factoryItem` hardcodes `origin: "board"` (`agent-loop-factory.ts:249-250`); `.c-heal-ready-item` loses CSS specificity to `.c-list > li` (`console.css:323,443`); `PipelineRail` puts `<span>` directly in `<ol>` (`PipelineRail.tsx:28-40`); `FeedbackControls` matches `"feedback-unkill".endsWith("kill")` (`FeedbackControls.tsx:29`) | Direct file reads + live `readAgentLoop("/home/ronen/develop/publicvirtuallibrary")` probe + `scripts/qa/heal-lib.js:407` + `scripts/qa/heal-act.js:526,592` | Secondary F-168 fix items |

## Candidate causes

| # | Cause | Likelihood | Discriminating test | Result |
|---|---|---|---|---|
| 1 | F-168 ran `next build` in `services/board/` while `agent-board.service` (`next start -p 3021`, started 13h earlier) kept running in memory, deleting the old `.next/static/chunks/*` hashes that the running server still references (HTTP 500 on CSS/JS) and never loading the new F-168 build; compounded by secondary F-168 view-model/UI/CSS defects found in code review | high | Fetch `/console?view=loop`, every `/_next/static/chunks/*` URL, and `/api/console/agent-loop` from running `:3021` vs a fresh `next start -p 3099` reading the same `.next/` | confirmed |
| 2 | F-168 introduced a compile/bundle/SSR crash inside `services/board/.next` that prevents Next.js from serving `/console` or its static chunks even on a freshly booted server | medium | Boot fresh `next start -p 3099` against current `services/board/.next` and fetch `/console?view=loop`, all static assets, and `/api/console/agent-loop` | refuted |
| 3 | Auth/cookie or `projects.json` misconfiguration causes `/console` to fail loading for `LibraryOS` | low | Probe `/api/console/board` and `/api/console/agent-loop` on `:3021` and `:3099` with `LibraryOS` token cookie | refuted |

## Ruled out

| Cause | Why ruled out | Evidence |
|---|---|---|
| Compile/bundle/SSR breakage in `services/board/.next` (Candidate 2) | A freshly started `next start -p 3099` serving the identical `.next` directory returns HTTP 200 on `/console?view=loop`, HTTP 200 on all 9 static CSS/JS chunks, and HTTP 200 with `hasHeal: true` on `/api/console/agent-loop`; `tsc --noEmit` and all 20 `agent-loop.test.ts` tests pass | Fresh `:3099` probe + `npm run lint` + `agent-loop.test.ts` (20/20 pass) |
| Auth/cookie or project root misconfiguration (Candidate 3) | Authenticated requests with the `LibraryOS` token succeed with HTTP 200 on `/api/console/board` (18 live rows) and `/api/console/agent-loop` (`environment: "development"`, `localArtifactsAvailable: true`) | Live `:3021` + `:3099` authenticated API probes |

## Falsification

- Reviewer: falsifier (agy:e8c5a951-886f-4595-a71f-c5129911dbd7)
- Strongest alternative: PID 143078 runs from a different/corrupted checkout than :3099 (or unconverged main 28d5813) — inspect unit WorkingDirectory, /proc/143078/cwd, and main HEAD.
- Test that separates it: systemctl --user cat agent-board.service && readlink /proc/143078/cwd && git -C /home/ronen/develop/agent-harness rev-parse HEAD -> WorkingDirectory and cwd match the :3099 tree (confirming stale in-memory server); if HEAD is 28d5813, rebuild must converge main first or regress :3021.
- Outcome: survived — 08:43 start vs F-168, :3021 vs :3099 chunk/API contrast, F-168 handoff, and 9 directly verified code/UI/CSS defects support Candidate 1; only external schema and cwd/main-convergence checks remain unverified.
- Residual uncertainty: PID 143078 cwd/WorkingDirectory and main checkout convergence were not verified in diagnosis; item.board_row and heal-act.js ok/verification.ok lack any cited file/fixture pointer (scripts/heal-act.js absent from f-169) and route.ts factoryRows omits done/archived rows; confidence medium.

## Outcome oracle

- Before (red): `http://127.0.0.1:3021/console?view=loop` serves old HTML (`Agent loop`), returns HTTP 500 on `/_next/static/chunks/1i8wjsipw2dlh.css` and `/_next/static/chunks/0-b1s2fxh_h8v.js`, renders blank unstyled shell (`broken-3021.png`), `/api/console/agent-loop` has `hasHeal: false`, and unit probes show `devCount` double-counting, `verified`/`detected` mis-staged as `attempting`, missing `healId` in `rowOrigin`, dropped origin on non-intake factory jobs, and `.c-heal-ready-item` specificity override.
- After (green): After landing F-169 and running `bash scripts/board-service.sh rebuild`, `http://127.0.0.1:3021/console?view=loop` serves `"Software factory"`, returns HTTP 200 on 100% of referenced `/_next/static/chunks/*` assets, `/api/console/agent-loop` returns `hasHeal: true` with accurate stages/origin/attempts, headless Edge renders the styled Dev loop UI cleanly, and all `services/board` unit/lint/build gates plus root `test:diagnosis`/`test:qa-plan`/`test:wiring`/`test:docs` pass.
- Command / observation: Live HTTP asset + API check against `http://127.0.0.1:3021/console?view=loop` and `/api/console/agent-loop`, headless Edge screenshot of `:3021`, and `cd services/board && npm run lint && npm run build && npx tsx --env-file=.env.test --test src/lib/agent-loop.test.ts`.
- Environment / surface: Local `agent-board.service` (`http://127.0.0.1:3021/console`) + `services/board` unit/build gates.
- Independent owner: `services/board/src/lib/agent-loop.test.ts` (F-169 progression block) + live HTTP/Edge verification against `http://127.0.0.1:3021`.

## Open questions

- None — root cause and secondary F-168 defects are directly observed; ready for falsifier review before code edits.
