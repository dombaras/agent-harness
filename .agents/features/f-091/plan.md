# F-091 — plan

## Value-first sequence

1. **Lease sidecar safety & shared governance core (`lease-lib.js`, `context-guard-core.js`)**: ignore `.state.json`/`.persona.json` in `readLeases` and clean `.state.json` on lease prune/clear; extend `context-guard-core.js` with `SESSION_STATE_SCHEMA = 1` serialization, `agy` tool/`update_steps` parity, pure worktree reroot rewriters, and bounded Stop verification continuation policy while preserving OpenCode wording verbatim.
2. **`agy` lifecycle hooks (`hooks.json`, `agy-guard.js`)**: wire `PreToolUse` `overwrite` worktree rerooting, `PostToolUse` tool/gate/failure tracking, `PreInvocation` turn/token/band governance with deduplicated `injectSteps` and `.agents/context-resume.json` writing (aligned with `F-082`), and bounded `Stop` inner verification continuation.
3. **Structured runner loop & verification (`run-loop-core.mjs`, `bin/agent-harness.js`, `tests/agy-governance.test.js`)**: upgrade `agent-harness run --agent agy` with `--output-format stream-json` NDJSON parsing and `isTechnicalFailure`/overflow classification, verify with automated tests, process gates, and live dual-CLI smoke oracles, and finalize.

## Product concepts applied

- **Single deterministic core, thin adapters**: turn/loop/`no_state`/band/reroot/Stop-continuation policies live in pure `context-guard-core.js` and `run-loop-core.mjs` so both OpenCode and `agy` stay consistent and unit-testable without subprocesses.
- **Zero OpenCode regression**: OpenCode's wording, `.opencode/**` plugins, and prompt-prefix files remain untouched, with byte-stability verified by `test:opencode-compat` and `test:prefix`.
- **Fail-safe bounded automation**: `Stop` continuation is strictly bounded (default cap 1), yields at budget boundaries so auto-resume hands off cleanly, and `stream-json` stops immediately on technical/infrastructure errors.
