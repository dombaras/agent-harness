# F-169 — plan

status: planned

## Value-first sequence

1. **Fix server & shared view-model correctness first** (operator gets accurate Heal stages, attempt outcomes, board matching, and consistent origin lineage across Intake and all downstream Dev stations): extract shared pure `services/board/src/lib/agent-loop-origin.ts`, preserve origin on journaled factory jobs in `agent-loop-factory.ts`, fix `healStageOf` / `attemptSummary` / `board_row` matching in `agent-loop.ts`, and lock every behavior with regression tests in `agent-loop.test.ts`.
2. **Fix UI resilience, accuracy, accessibility, and layout** (operator gets a crash-free, scannable Software factory UI on real 15+ row projects): guard missing `data.heal` and fix `devCount` double-counting in `AgentLoopPanel.tsx`; surface state badges and fix `classified` stat label in `HealSection.tsx` + `strings.ts`; use shared origin helper in `labels.ts`; fix valid `<ol><li>` markup in `PipelineRail.tsx`; fix `feedback-unkill` button variant in `FeedbackControls.tsx`; fix `.c-list > li.c-heal-ready-item` specificity, selected tab pill contrast, and bounded scroll containers in `console.css` / `IntakeStationCard.tsx` / `HealSection.tsx`.
3. **Add safe live-service rebuild lifecycle** (operator never hits stale-chunk HTTP 500s again after a board-service change): add `rebuild` action to `scripts/board-service.sh` (build + restart + health probe).
4. **Verify, finalize, and rebuild live service**: run `services/board` lint/tests/build + root gates (`test:diagnosis`, `test:qa-plan`, `test:wiring`, `test:docs`, `test:product`, `test:quality`), finalize via `npm run finalize -- --feature F-169`, run `bash scripts/board-service.sh rebuild` on `main`, and verify live `http://127.0.0.1:3021/console?view=loop` assets, API, and rendered screenshot.

## Product concepts applied

- **The 5 UI states** — defensive fallback for missing `heal` (degrades cleanly to unavailable instead of throwing), bounded empty/partial/populated states across all Dev stations and Heal columns.
- **Progressive disclosure & no dead-ends** — ready-for-dev heal items surface at the top of the Heal tab with one-click Take action; state badges (`verified`, `quarantined`, `escalated`) make each item's next step legible; bounded scrollable station/stage lists keep every station and downstream section reachable without walls of cards.
- **RTL** — logical CSS properties (`inset-inline-*`, `margin-inline-start`) preserved in all new/updated rules.
