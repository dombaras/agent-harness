# F-090 — plan

## Value-first sequence

1. **Antigravity store & transcript parser (`agy-store-lib.js`)**: resolve `~/.gemini/antigravity-cli/{conversation_summaries.db,brain/*/transcript.jsonl}`, parse workspace URIs (including linked worktrees), decode JSON-encoded tool args, pair `PLANNER_RESPONSE` tool calls with `GENERIC` outcomes, compute `Orchestrator (Neon)`/`Carbon` handoff ratios, persona grants, hook denials, and loop counts into the normalized `provider-stats/1` schema.
2. **Unified reporting (`provider-stats.js`, `session-recon.js`, `agent-report.js`)**: add `--runtime opencode|agy|all`, preserve OpenCode-only `runDb`/fixture backward compatibility, support `agy:<uuid>` handoff joins, classify `agy` tools (`run_command`, `read_file`, `edit_file`, `write_file`, `run_workflow`, `invoke_subagent`, `exit_plan_mode`), and render side-by-side runtime + `agyEfficiency` metrics.
3. **Unified KPIs, `heal` ingestion, tests & live dual-CLI verification (`kpi-lib.js`, `heal.js`, `tests/agy-telemetry.test.js`)**: add cross-CLI KPIs (`orchestrator_handoff_ratio`, `persona_dispatch_rate`, `hook_denial_rate`), wire `telemetrySamples` into `heal.js` (`ingest` + `buildReport`), sync deployed copies, run automated + live dual-CLI oracles, and finalize.

## Product concepts applied

- **Zero fabricated telemetry**: missing stores or unpopulated fields remain unobserved (`null` / `available: false`) rather than guessed; requesting an unavailable explicit `--runtime` fails loudly.
- **Single normalized schema**: `agy-store-lib.js` emits the `provider-stats/1` session and tool-part contract so aggregation, loop detection, and handoff joins work uniformly across OpenCode and `agy`.
- **Backward-compatible defaults**: callers passing injected OpenCode `runDb`/`query`/`store` without `runtime` stay scoped to OpenCode so existing hermetic tests never leak host state.
