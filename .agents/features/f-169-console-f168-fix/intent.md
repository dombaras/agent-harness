# F-169 — Fix broken software factory console from F-168

status: approved

## Actor(s)

- Project operator (developer using the local Harness Console at `http://localhost:3021/console` to monitor and drive the Dev loop and Heal loop across linked projects like LibraryOS and agent-harness).

## Need

After F-168 redesigned the software factory UI (Dev loop / Heal loop separation), the live console at `:3021/console` broke completely (unstyled blank page due to HTTP 500 on static CSS/JS chunks because `agent-board.service` was never rebuilt/restarted after `next build`), and several view-model, origin-tracking, and UI/CSS defects in F-168's code degrade real-project usage.

## Outcome

The operator opens `http://localhost:3021/console?view=loop` and sees a styled, interactive, accurate Software factory console with working Dev loop and Heal loop tabs, exact counts, preserved heal/feedback lineage across stations, clean layout on realistic 15+ row boards, and a single `scripts/board-service.sh rebuild` command that safely rebuilds and restarts the live service without leaving stale chunks behind.

## Acceptance criteria

- Live `http://127.0.0.1:3021/console?view=loop` loads with HTTP 200 on every referenced `/_next/static/chunks/*` CSS and JS asset and serves the Software factory UI + `heal` API snapshot.
- `AgentLoopPanel` never crashes when `data.heal` is absent (degrades to unavailable) and the Dev loop tab badge counts in-flight factory work accurately without double-counting queued jobs.
- `buildHealView` classifies `detected`/`classified`/`reopened` as `classified` (not `attempting`), surfaces explicit `item.state` badges (e.g., `verified`, `quarantined`, `escalated`, `reverted`), respects `item.board_row`, and extracts real `heal-act.js` attempt outcomes (`ok` / `verification.ok`).
- Origin derivation (`board | heal | feedback`) has a single client-and-server implementation (`agent-loop-origin.ts`), reconstructs `[heal:<source>:<sig8>]` ids on both server and client, avoids false-tagging human `[heal]` features, and preserves heal/feedback origin on journaled factory items past Intake.
- `PipelineRail` renders valid `<ol><li>` HTML, `ReadyCard` items stack cleanly (`.c-list > li.c-heal-ready-item`), station and heal-stage lists scroll within bounded heights instead of stretching sibling cards, and `FeedbackControls` only styles `feedback-kill` as destructive (not `feedback-unkill`).
- `scripts/board-service.sh rebuild` builds `services/board/` and restarts `agent-board.service`, verifying health.

## Boundaries

- In scope: `services/board/src/lib/agent-loop*.ts`, `services/board/src/components/console/agent-loop/**`, `services/board/src/components/console/strings.ts`, `services/board/src/app/console/console.css`, `scripts/board-service.sh`, F-169 feature/QA/handoff docs, `CHANGELOG.md`, and live `agent-board.service` rebuild/restart after landing.
- Out of scope: Changing the board database schema, modifying `services/board/console-src/` legacy reference files, or changing the `heal.js` CLI behavior itself.

## Open questions

- None.
