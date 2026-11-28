# F-082 — diagnosis

status: confirmed
symptom: auto-resume-silent-stop
confidence: high
owner: harness-repo
falsifier: orchestrator (runtime evidence below)

## Observed vs expected

- Observed: session `ses_de13f248dffex5x60XJBwz4Gvj` (`/home/ronen/develop/publicvirtuallibrary`, "Resuming F-373-F390 autonomous orchestrator") crossed the 60-turn checkpoint band at 23:11:04, wrote `.agents/handoffs/F-373-390.md`, and stopped cleanly at 23:11:41. No `.agents/context-resume.json` marker was written, so the TUI never auto-resumed and the user had to type `/resume` manually.
- Expected: a session whose guard nudge says "STOP this transcript at the current phase boundary" must leave a resume marker at the same crossing; the TUI/runner then starts a fresh bounded context with no manual command.
- Evidence pointer: `publicvirtuallibrary/.agents/guard-events.jsonl:2098` (band checkpoint turn 60), `:2103` (final auto-checkpoint-skip), `publicvirtuallibrary/.agents/auto-checkpoint.json` (`feature: null`, turn 65).

## Evidence

| # | Evidence | Source (file:line / command / log) | Supports |
|---|---|---|---|
| 1 | The turn-band checkpoint fired at turn 60 | `publicvirtuallibrary/.agents/guard-events.jsonl:2098` `{"kind":"band","band":"checkpoint","turn":60}` | candidate 1 |
| 2 | The checkpoint nudge tells the session to stop | `scripts/qa/context-guard-core.js:98` "then STOP this transcript at the current phase boundary" | candidate 1 |
| 3 | The marker was only armed in the request-band branch | `.opencode/plugins/context-guard.ts:997-1011`; the turn-band branch at `:993-996` only logged | candidate 1 |
| 4 | The final request was below the request checkpoint threshold | last assistant message: `input 1241 + cache.read 116736 = 117,977`; threshold `scripts/qa/context-guard-core.js:44` `checkpoint: 120000` | candidate 1 |
| 5 | `shouldWriteContextResume("warn")` is false | `scripts/qa/context-guard-core.js:1800-1802`; runtime probe printed `117977 warn arm=false` | candidate 1 |
| 6 | No marker file existed | `glob .agents/context-resume*` in publicvirtuallibrary returned none | candidate 1 |
| 7 | The guard's stop fallback skipped | `guard-events.jsonl:2103` `auto-checkpoint-skip ... no feature (linked branch/unique In-progress row)`; `auto-checkpoint.json` `feature:null` | candidate 2 |
| 8 | The TUI fallback cannot fire on `main` | `.opencode/plugins/context-resume/tui.tsx:389` returns when `!branchFeature`; `branchAt(main)` has no feature | candidate 2 |
| 9 | A batch handoff would seed the wrong file | `featureFromBranch("F-373-390") === "F-373"`; `tui.tsx:414-416` read `<feature>.md`; `.agents/handoffs/F-373.md:80` has `outcome: shipped` | candidate 3 |

## Candidate causes

| # | Cause | Likelihood | Discriminating test | Result |
|---|---|---|---|---|
| 1 | The turn-band checkpoint is a separate trigger from the request-token band, and only the request band armed the marker. A session that obeys the turn-band "stop" at 117,977 tokens never reaches 120K, so no marker is written. | high | drive `session.step.ended` through the pure core with a 60-turn crossing and <120K request tokens; assert the plugin calls `writeContextResume` on `note.band`, and `shouldWriteContextResume("checkpoint")` is true | confirmed |
| 2 | Even with a marker, the main-checkout stop fallback has no feature: the batch program has no unique In-progress board row and `main` has no branch feature, so both the guard and TUI fallbacks skip. | high | replay the final idle through `writeStopCheckpoint`: `sessionFeatures` null + `fallbackFeature` null → skip log; the runtime log is the proof | confirmed (secondary) |
| 3 | A main marker for a batch handoff would resolve `F-373-390` to `F-373` and seed from the shipped `F-373.md`, so the resume would stop as "landed" instead of using the batch checkpoint. | medium | call `selectMainResumeCandidate` with a candidate `{feature:"F-373", handoff:"F-373-390.md"}`; without the `handoff` field the consumer cannot read the right file | confirmed (latent) |
| 4 | Another live session blocked the resume | low | no `context-resume-skip` "another live session" event for this session; the run had only its own lease | ruled out |
| 5 | The plugin was not loaded | low | the same session has `band`, `request`, `no_state`, `auto-checkpoint-skip`, and `orient` events from the guard | ruled out |

## Ruled out

| Cause | Why ruled out | Evidence |
|---|---|---|
| Another live session shares the checkout | the resume path was never reached (no `context-resume-skip` lease event); the session was the only primary in the main checkout | `guard-events.jsonl` session slice 1832-2103 |
| The guard plugin was not running | it logged band/request/no-state/todo events for the whole session | same slice |
| The provider failed the turn | the final assistant message finished `stop`, then `session.execution.succeeded` idle | `session_message` seq 741/749 |

## Falsification

- Reviewer: orchestrator (falsifier pass over the runtime log and pure core).
- Strongest alternative: the marker was written but the TUI ignored it because another live session or a stale marker blocked the resume.
- Test that separates it: check for `.agents/context-resume.json` and a `context-resume`/`context-resume-skip` event at 23:11:04-23:11:41. Neither exists; the only event is `auto-checkpoint-skip`. The marker was never written, so the TUI never had a chance.
- Outcome: the alternative is false; the failure is upstream of the TUI's resume decision.
- Residual uncertainty: the exact provider context ceiling for `deepseek-v4.1-flash` is not needed to explain the stop; the recorded 117,977 tokens and the turn-60 nudge are sufficient.

## Outcome oracle

- Before (red): a turn-band checkpoint at <120K request tokens leaves no marker; the session stops and waits for `/resume` (runtime: `band checkpoint turn 60` at 23:11:04, no marker).
- After (green): the same crossing calls `writeContextResume` on `note.band`; `shouldWriteContextResume("checkpoint"/"new-context"/"hard")` is true; the marker carries the exact `handoff` stem and the TUI reads that file.
- Command / observation: `node --test tests/agent-harness.test.js tests/context-resume.test.js`; the new assertions fail on the old source (`shouldWriteContextResume("new-context")` false, no `note.band` arm, no `handoff` in the marker) and pass on the new source.
- Environment / surface: pure `context-guard-core.js` + plugin source-contract tests; no provider or live session needed.
- Independent owner: the source-contract tests read the template/deployed plugin, not the implementation helper, so they fail if the wiring regresses.

## Open questions

- none
