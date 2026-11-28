# F-089 — Unified Runtime Phase 2: Enforced `agy` Personas via `run_workflow` (v0.8.0)

status: in-progress

## Actor(s)

- An `agy` orchestrator developer dispatching harness personas (`planner`, `qa-architect`, `falsifier`, `frontend-engineer`, etc.) via `run_workflow`: expects preflight validation before spending tokens, strict structured `finish` outputs (`{result, files_changed, evidence, deferred_risks}`), capacity-aware concurrency, and real path-glob write ACL enforcement in `agy-guard.js`.
- An OpenCode developer or CI runner: expects all 16 `.opencode/agents/*.md`, `.opencode/plugins/dispatch.ts`, and OpenCode prompt-prefix byte counts to remain completely untouched and passing.

## Need

Baseline telemetry (`docs/unified-runtime-roadmap.md` §Phase 2) showed `0 / 10` `agy` conversations dispatched personas (`sub=0`):
1. `agy` lacked a `dispatch_persona`-equivalent workflow wrapper that preflights personas, binds temporary write/shell grants, enforces strict JSON `finish` schemas, and honors `capacity-lib.js` limits.
2. `agy-guard.js` did not enforce persona path-glob write ACLs or shell bans for workflow-spawned agents, nor did `lease-lib.js` distinguish temporary child workflow sessions from competing primary sessions (risking false branch-switch denials or parent fallback checkpoint overwrites).

## Outcome

- `templates/.agents/workflows/persona_dispatch.py` and `templates/.agents/workflows/feature_pipeline.py` ship as self-contained `run_workflow` DAGs backed by `scripts/qa/agy-persona-lib.js` and `scripts/qa/dispatch-persona.js`, enforcing preflight, disjoint parallel checks, `capacity-lib.js` concurrency caps, strict JSON-schema `finish` outputs, and automatic `## Dispatch log` recording.
- `agy-guard.js` enforces per-persona path-glob write ACLs and shell bans via signed/validated session grants and recognizes parent/child leases in `lease-lib.js` without false branch-switch blocks or child checkpoint clobbers.
- `templates/.opencode/agents/*.md`, `.opencode/plugins/dispatch.ts`, and root/shared prefix files stay completely untouched with zero cross-CLI prefix tax.

## Acceptance criteria

- `persona_dispatch.py` and `feature_pipeline.py` preflight via `dispatch-persona.js` (`runtime: "agy"`), reject invalid/out-of-scope dispatches before spawning agents, enforce `{result, files_changed, evidence, deferred_risks}` JSON schema on `finish`, and clean up grants/leases in `finally`.
- `agy-guard.js` denies out-of-scope `edit_file`/`write_file` and shell-banned `run_command` for bound persona children (logging `"kind":"persona-acl"` to `.agents/guard-events.jsonl`), while allowing same-family parent/child execution without branch-switch self-conflict.
- Live T2 smoke in `agy` dispatches `planner` + `qa-architect` + `falsifier` via `run_workflow`, rejects an out-of-scope write attempt in `agy-guard.js`, and records a valid `## Dispatch log` passing `npm run test:governance`.
- `npm run lint`, `npm run test:agy`, `npm run test:quick`, `npm test`, `npm run test:pack`, `npm run test:prefix`, `npm run test:opencode-compat`, `npm run test:dispatch`, `npm run test:wiring`, `npm run test:product`, `npm run test:docs`, `npm run test:quality`, and `npm run test:qa-plan -- --base=origin/main` all pass.

## Boundaries

- In scope: `templates/scripts/qa/{agy-persona-lib.js,dispatch-persona.js,lease-lib.js}`, `templates/.agents/plugins/agent-harness/{hooks/agy-guard.js,rules/AGENTS.md}`, `templates/.agents/workflows/{persona_dispatch.py,feature_pipeline.py}` (plus synced deployed copies), `bin/agent-harness.js` (`dogfood` + `doctor`), `package.json` (`0.8.0`), `CHANGELOG.md`, `tests/{agy-persona-workflow,agy-coexistence}.test.js`.
- Out of scope: edits to `.opencode/agents/*.md`, `.opencode/plugins/dispatch.ts`, `AGENTS.md`, `.agents/AGENTS.md`, `.agents/rulebook.md`, `.agents/rules/00-operating.md`; cross-CLI telemetry ingestion (`F-090`); turn-60 auto-resume (`F-091`).

## Open questions

- none.
