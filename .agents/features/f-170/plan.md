# F-170 — Implementation Plan

## Value-first sequence

1. **Pure context-cap decision engine in `context-guard-core.js`**: add tunable `DEFAULT_AGY_CAP` thresholds (`agy_wrap_up_tokens: 160000`, `agy_hard_terminate_tokens: 190000`, `agy_wrap_up_grace_turns: 4`) parsed additively in `parseThresholds` without altering existing `turns`/`stuck`/`request`/`todo` objects; persist `capWrapUpActive`, `capWrapUpTurns`, `capFinalizing`, and `lastCompactedStep` in session state; export pure helpers (`agyContextCapEnabled`, `isAgyFinalizationCommand`, `isAgyWrapUpToolCall`, `evaluateAgyContextCap`, `agyCapTerminateMessage`) and `AGY_BAND_TEXT` updates while keeping OpenCode outputs byte-identical.
2. **Mechanical Stage 1 (`PreToolUse`) + Stage 2 (`PreInvocation`) enforcement and `/compact` recovery in `agy-guard.js`**: enforce the wrap-up allowlist past 160K (with finalization carve-out and kill switch), terminate before 200K with fallback checkpoint + `context-resume.json` + strict protojson `errorMessage` + `terminationBehavior: "terminate"`, raise `TRANSCRIPT_TAIL_BYTES` to 256KB, and handle `CHECKPOINT` compaction entries in `readLatestTranscriptTokens`.
3. **Lease leak & subagent child-detection fixes in `agy-guard.js`**: detect `invoke_subagent` children via payload/env/`conversation_summaries.db` (`parent_conversation_id` / `nesting_depth > 0`) so they write child leases and skip primary state/cap, and release primary `<sid>.json` lease files on idle `Stop` (while keeping `.state.json` and `.worktree` intact for multi-turn interactive resumption).
4. **Lockstep deploy & documentation**: copy updated `context-guard-core.js`, `agy-guard.js`, and `orchestration.md` from `templates/` to their deployed paths, documenting the `agy` mechanical context cap thresholds and kill switch in `orchestration.md` without breaking `test:prefix` or `parseThresholds` assertions.
5. **Verification & release tail**: add targeted unit and hook-integration tests in `tests/agy-governance.test.js` and `tests/agy-context-guard-delta.test.js`, run `npm run lint`, `npm run test:agy`, `npm run test:quick`, and `gates --phase=pre-push`, bump `package.json` to `0.9.26`, update `CHANGELOG.md`, and land with `npm run finalize -- --feature F-170`.

## Product concepts applied

- **Bounded orchestration without traps**: users get an automatic guardrail below the 200K cliff while retaining safe wrap-up, finalization carve-out, `/compact` unblocking, and an explicit env kill switch.
- **Zero-speculation evidence**: every rule (wrap-up allowlist, `/compact` `CHECKPOINT` handling, `conversation_summaries.db` `parent_conversation_id` lookup, primary lease release on `Stop`) maps directly to observed transcripts and guard-event logs.
- **Template-first lockstep**: harness-owned changes originate in `templates/` and mirror verbatim to deployed copies.

## Shared contracts & ownership

- `templates/scripts/qa/context-guard-core.js` + `scripts/qa/context-guard-core.js` — owns `DEFAULT_AGY_CAP`, `AGY_BAND_TEXT`, `agyContextCapEnabled`, `isAgyFinalizationCommand`, `isAgyWrapUpToolCall`, `evaluateAgyContextCap`, `agyCapTerminateMessage`, and persisted cap state fields.
- `templates/.agents/plugins/agent-harness/hooks/agy-guard.js` + `.agents/plugins/agent-harness/hooks/agy-guard.js` — consumes `context-guard-core.js` cap helpers; owns `readLatestTranscriptTokens` compaction detection, `resolveSubagentParent`, `releasePrimaryLease`, `PreToolUse` wrap-up gate, and `PreInvocation` hard termination.
- `templates/.agents/memory/orchestration.md` + `.agents/memory/orchestration.md` — documents `agy_wrap_up_tokens`, `agy_hard_terminate_tokens`, `agy_wrap_up_grace_turns`, and `AGENT_AGY_CONTEXT_CAP=0`.
- `tests/agy-governance.test.js` & `tests/agy-context-guard-delta.test.js` — verify all cap stages, carve-outs, `/compact` recovery, lease cleanup, and subagent child detection.

## Execution & dispatch note

- Tier: T2 (`scripts/qa/dispatch-tier.js`).
- `product-manager` dispatch via `persona_dispatch.py` was attempted (`product-manager-76e1bfe26ebc`) and blocked by a pre-existing cross-worktree grant-lookup mismatch (session launched in main checkout while worktree is `f-170`, causing `workspace="inherit"` child hooks to search `main/.serve/sessions/grants/` instead of `worktree/.serve/sessions/grants/`). Per the dispatch failure ladder (`.agents/rulebook.md` §5), feature docs, QA plan, and implementation execute inline and are logged honestly as `degraded:` in `.agents/handoffs/F-170.md`.
