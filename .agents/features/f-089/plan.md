# F-089 — plan

## Value-first sequence

1. **Parent/child lease & runtime-aware persona preflight (`lease-lib.js`, `dispatch-persona.js`)**: distinguish child workflow leases from competing primary sessions (`isChildLease`, `sameSessionFamily`, `otherLiveLeases`, orphaned child pruning) and teach `dispatch-persona.js` `runtime: "agy"` model-tier mapping, glob-aware `canEditPath`, and structured `finish` prompts while keeping OpenCode output byte-identical.
2. **Grant/ACL/concurrency/dispatch-log engine & `agy-guard.js` enforcement (`agy-persona-lib.js`, `agy-guard.js`)**: implement signed-ID session grant lifecycle, fail-closed persona write-glob and shell ACL checks, parallel disjointness + `capacity-lib.js` concurrency caps, and `## Dispatch log` recording, then wire thin `SessionStart`, `PreToolUse`, and `Stop` hooks in `agy-guard.js`.
3. **Self-contained `run_workflow` scripts, `agy`-only rules, CLI wiring, tests & live dual-CLI verification**: ship `persona_dispatch.py` and `feature_pipeline.py` under `templates/.agents/workflows/`, update `agy` plugin `rules/AGENTS.md` and `bin/agent-harness.js` (`dogfood` + `doctor`), bump to `0.8.0`, pass all automated gates + live `agy` & OpenCode oracles, and finalize.

## Product concepts applied

- **Single source of truth for persona contracts**: `dispatch-persona.js` parses `.opencode/agents/*.md` once so OpenCode and `agy` enforce identical write globs and shell permissions with zero duplication.
- **Zero cross-CLI prefix tax**: OpenCode files and shared `AGENTS.md`/rulebook prefix files remain byte-identical; workflow guidance lives strictly in `agy`-plugin-scoped `rules/AGENTS.md`.
- **Fail-closed ACLs & capacity-bounded fan-out**: missing/expired grants deny writes/shell, `Stop` cleans up child leases without clobbering parent checkpoints, and `feature_pipeline.py` throttles parallelism against `capacity-lib.js`.
