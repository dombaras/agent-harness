# F-090 — Unified Runtime Phase 3: Cross-CLI Telemetry & Model Optimization (v0.8.3)

status: in-progress

## Actor(s)

- An Antigravity CLI (`agy`) developer or orchestrator: expects `npm run report -- --cost`, `npm run report:recon`, `provider-stats.js`, and `heal report` to measure real `agy` sessions (tokens, `Orchestrator (Neon)` planner/executor handoffs, persona dispatches, and hook denials) alongside OpenCode sessions without fabricating numbers.
- An OpenCode developer or CI runner: expects existing OpenCode-only telemetry, `--fixture` behavior, and `runDb` unit tests to remain completely backward-compatible and green.
- A self-healing loop operator: expects `heal report` and `heal run` to ingest cross-CLI KPIs from both OpenCode and `agy` without breaking empty-project `unobserved: true` behavior.

## Need

Phase 2 (`F-089`) enabled enforced persona dispatch in `agy`, yet the harness's measurement loop (`provider-stats.js`, `session-recon.js`, `agent-report.js`, `kpi-lib.js`, `heal.js`) remained blind to `agy`:
1. `store-lib.js` only reads OpenCode's SQLite DB (`session_v2`/`session_message`), leaving `~/.gemini/antigravity-cli/conversation_summaries.db` and `brain/*/transcript.jsonl` unmeasured.
2. `agent-report --cost` could not join handoffs recording `- session: agy:<uuid>` and `session-recon` did not classify `agy` tool calls (`run_command`, `read_file`, `edit_file`, `write_file`, `run_workflow`, `invoke_subagent`, `exit_plan_mode`) or hook denials.
3. `heal report` did not ingest runtime telemetry KPIs across OpenCode and `agy` or track `Orchestrator (Neon)` planner/executor efficiency.

## Outcome

- `templates/scripts/qa/agy-store-lib.js` (and deployed `scripts/qa/agy-store-lib.js`) reads `~/.gemini/antigravity-cli/{conversation_summaries.db,brain/*/transcript.jsonl}` into the normalized `provider-stats/1` session and tool-part schema, classifying `Orchestrator (Neon)`/`Orchestrator (Carbon)` handoff ratios, persona grants, and hook denials.
- `provider-stats.js`, `session-recon.js`, and `agent-report.js` support `--runtime opencode|agy|all`, reporting OpenCode and `agy` side by side while preserving OpenCode-only test/fixture backward compatibility.
- `kpi-lib.js` and `heal.js` ingest cross-CLI telemetry KPIs (`orchestrator_handoff_ratio`, `persona_dispatch_rate`, `hook_denial_rate`, `cache_hit_rate`, `tool_error_rate`, `wrong_tool_rate`, etc.) across both runtimes.

## Acceptance criteria

- `agy-store-lib.js` parses `conversation_summaries.db` and `brain/*/transcript.jsonl`, decodes double-encoded JSON tool args, matches workspace URIs (including linked `.worktrees/`), pairs `PLANNER_RESPONSE` tool calls with `GENERIC` outcomes, detects loops, and summarizes runtime efficiency.
- `provider-stats.js`, `session-recon.js`, and `agent-report.js` support `--runtime opencode|agy|all` and report both runtimes side by side (`byRuntime`, `agyEfficiency`, `agy:<uuid>` handoff joins) while keeping OpenCode-only fixtures green.
- `npm run report -- --cost --since=7d` and `npm run report:recon` report both `opencode` and `agy` sessions on this machine, `heal report` ingests both, and `npm run lint`, `npm run test:agy`, `npm run test:quick`, `npm run test:heal`, `npm test`, `npm run test:pack`, and all process gates pass.

## Boundaries

- In scope: `templates/scripts/qa/{agy-store-lib.js,provider-stats.js,session-recon.js,kpi-lib.js}`, `templates/scripts/{agent-report.js,heal.js}` (+ deployed `scripts/` copies), `tests/agy-telemetry.test.js`, `package.json` (`0.8.3`), `CHANGELOG.md`, `.agents/{features/f-090,qa-plans/F-090.md,handoffs/F-090.md}`.
- Out of scope: `agy` `PreToolUse` overwrite rerooting / turn-60 auto-resume (`F-091`), `heal-act.js` repair dispatch (`F-092`), edits to `.opencode/agents/*.md` or `AGENTS.md` prefix files.

## Open questions

- none.
