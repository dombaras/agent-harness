# F-170 — Enforce Mechanical Context Capping & Fix Lease Leaks in `agy`

## Actors

- **Interactive `agy` developer**: runs multi-step feature sessions in Antigravity CLI (`agy`) and relies on the harness to keep context under the 200K long-context cost/quality cliff without having to manually watch token meters.
- **Unattended `agent-harness run --agent agy` runner**: chains bounded phases automatically across `.agents/context-resume.json` handoffs and depends on accurate lease isolation and resumable context boundaries.
- **Harness maintainer**: maintains parity between `templates/` and deployed repo copies while keeping OpenCode behavior and contracts untouched.

## Need

Live telemetry from interactive `agy` sessions showed four concrete failures:
1. Advisory-only context nudges failed to stop runaway transcript growth (`d6c00a30`: 299K tokens / 70 turns; `71764958`: 408K / 93 turns; `e76b3e73`: 408K / 92 turns; `a2c58818`: 278K / 23 turns), repeatedly crossing the 200K long-context cliff.
2. `PreToolUse` had no mechanical wrap-up gate past the 160K `intervene` cap, so sessions continued editing code, reading files, and spawning subagents well past budget.
3. `PreInvocation` had no mechanical hard termination (`terminationBehavior: "terminate"` + `errorMessage`) before 200K, and `readLatestTranscriptTokens` ignored `/compact` `CHECKPOINT` entries, risking lockout after compaction.
4. `.agents/guard-events.jsonl` recorded 0 `context-resume` writes vs 180 `context-resume-skip` events because primary sessions never cleared their active lease file on `Stop`, and `invoke_subagent` children (which lack persona grants) wrote primary leases instead of child leases — poisoning parent `otherLiveLeases` checks.

## Outcome

Interactive and runner-driven `agy` sessions are mechanically capped below the 200K cliff with zero trap states, clean `/compact` recovery, and accurate lease cleanup so `context-resume.json` arms reliably whenever a session hits a context boundary.

## Acceptance criteria

- At the wrap-up threshold (`agy_wrap_up_tokens`, default 160K, or `hard_safety_turn_limit` = 100 turns), `agy-guard.js` enters wrap-up mode and `PreToolUse` denies non-wrap-up tools (code edits, broad reads, arbitrary shell commands, subagent/workflow dispatches), allowing only `scripts/checkpoint.js`, `scripts/finalize.js`/`scripts/ship.js`, `scripts/backlog.js` (read/archive/prune), `scripts/serve.js` (stop/prune/reap/list), read-only `git status`/`diff`/`rev-parse`/`branch`/`log`, checklist/user-notification tools (`update_steps`/`todowrite`/`task_boundary`/`notify_user`/`ask_question`), and `.agents/handoffs/*.md` reads/writes.
- At the hard ceiling (`agy_hard_terminate_tokens`, default 190K) or after exceeding wrap-up grace turns (`agy_wrap_up_grace_turns`, default 4) while not finalizing, `PreInvocation` writes a deterministic fallback checkpoint (when a feature is active), arms `.agents/context-resume.json`, logs `context-cap-terminate`, and returns strict protojson `{ injectSteps: [{ errorMessage: { userMessage } }], terminationBehavior: "terminate" }` whose message guides `/compact` or fresh resume and classifies cleanly as `contextOverflow` (not a technical failure) in `run-loop-core.mjs`.
- Finalization carve-out: initiating `npm run finalize` / `scripts/finalize.js` / `npm run ship` / `scripts/ship.js` during wrap-up sets `capFinalizing` so `PreInvocation` does not terminate a session mid-finalization.
- Compaction recovery: when `/compact` writes a `CHECKPOINT` entry to `transcript.jsonl` (or a later `PLANNER_RESPONSE` drops below `agy_wrap_up_tokens`), `readLatestTranscriptTokens` detects compaction and clears wrap-up/cap state immediately without locking out the compacted session.
- Explicit escape hatch: setting `AGENT_AGY_CONTEXT_CAP=0` (or `AGENT_AGY_HARD_CAP=0`) disables both Stage 1 wrap-up denies and Stage 2 hard termination.
- Primary `Stop` (when idle and not continuing) removes the session's active lease file `<sid>.json` while preserving `<sid>.state.json` and `<sid>.worktree` so multi-turn interactive sessions retain state while ended/idle sessions no longer block sibling `context-resume` or branch switches.
- `invoke_subagent` children are detected via payload/env/`conversation_summaries.db` (`parent_conversation_id` / `nesting_depth > 0`), tagged as child leases (`role: "child"`), excluded from primary context capping and `otherLiveLeases`, and fully cleared on `Stop`.
- OpenCode `BAND_TEXT`, `REQUEST_BAND`, `DEFAULT_REQUEST`, `DEFAULT_TURNS`, `DEFAULT_STUCK`, and default `parseThresholds` fields remain byte-identical; `templates/` and deployed copies stay in lockstep.

## Non-goals

- Changing OpenCode plugin wording, bands, or blocking rules.
- Altering `agy` CLI internals or auto-invoking `/compact` from inside a hook (unsupported by `agy` hook protojson).
- Modifying `agy-persona-lib.js` grant routing across main/worktree checkouts (logged as a separate follow-up).
