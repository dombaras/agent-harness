# F-175 — Console UX v2: one queue, one Dev factory

## Actor(s)/Who
- The operator: the person running the harness and deciding whether to let work continue, inspect it, or intervene.

## Need/Why
- Today the operator scans a crowded console instead of reading it: each screen presents too many equally loud facts, there is no single question per screen, status is repeated, and implementation vocabulary leaks into the interface.
- The operator must be able to understand the loop without learning its internals or switching between competing panels to find what is happening.

## Outcome
- One calm control room per loop answers, in order: **Is it running? → What is it doing? → What needs me?**
- The board remains the single queue; Dev is the only factory; Self-heal is a producer that shows what it found and where promoted work is in the shared queue/factory.
- This feature changes the console surface only. F-173 backend/APIs stay unchanged, and F-175 adds no orchestrator behavior.
- Locked navigation and presentation: Dev loop is the default landing; the tab is named **Self-heal**; Dev uses a run list with a stage track (not kanban); Board remains a top-level tab; health is one visible line with details in a drawer.

## Acceptance criteria (list)
1. **Slice 1 — Dev control room**
   - A first-time operator can answer “Is it running?”, “What is it doing?”, “What needs me?”, “What happens next?”, and “Where is F-x?” without scrolling or opening a terminal.
   - Above the fold, Dev has at most three zones: header, needs-you, and active runs; the surface has at most six actions total.
   - Each run row shows its ID, task, status, stage position, elapsed time, and one primary action; the stage track makes completed, current, and pending stages distinguishable.
   - The shared board queue is the only queue. “Next up” explains why the next item is selected; queue and activity details do not compete with active runs.
2. **Slice 2 — one drawer + URL state**
   - Selecting a work item opens one shared drawer for its details; history, docs, attempts, logs, workspace, and capacity details live there rather than in permanent competing panels.
   - The selected loop and work item are reflected in the URL; opening a direct link or reloading restores the selected view and drawer, and closing the drawer clears the item selection.
   - Each fact has one home: the same status is not duplicated between the header and rows.
3. **Slice 3 — Self-heal**
   - The view is labeled **Self-heal** and presents fixes as a list with stage filters, not a kanban board or a second pipeline.
   - Blocked and needs-you items appear before closed or healthy content. Each fix row shows severity, human title, stage, age, and one primary action.
   - Self-heal is presented as a producer: promoted work is tracked through the shared F-x queue and Dev factory; there is no separate fix backlog or duplicate handoff queue.
   - Health and source freshness fit in one summary line; details are in the drawer. Raw internal states are rendered as human-readable wording, not exposed on the main surface.
4. **Slice 4 — polish and prune**
   - Both views handle ideal, empty, loading, error, and partial states; missing data is shown as “—”, never fabricated as `0`.
   - The console passes keyboard-only navigation, has dark-mode parity, and has no horizontal scrolling at 768px.
   - Obsolete duplicate panels and repeated status/health/activity presentations are removed from the main surfaces rather than layered under the new layout.
   - Existing F-173 API/unit tests remain green; view-model assertions cover stage grouping, needs-you derivation, and handoff state.
