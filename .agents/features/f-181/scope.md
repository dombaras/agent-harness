# F-181 — scope

status: scoped

## Technical constraints

- Node >= 20.19, CommonJS, zero runtime dependencies in target repositories. zod v4 and picomatch are bundled into templates/scripts/qa/vendor/ with esbuild as a devDependency only.
- Harness-owned files are edited under templates/ and contrib/ first, then synced to deployed scripts/ copies; test:sources enforces parity.
- No second durable store: state.json changes stay additive; attempt traces are separate files; SQLite migration remains owned by the autonomous-agent-upgrade plan.
- Global freshness hooks must treat AGENT_HARNESS_ORCHESTRATOR_WORKER=1 as passive status only.
- Hardcoded T3/deny floor is defined once in orchestrator-lib and shared with the autonomous-agent-upgrade contracts.

## Blast radius

- Orchestrator control plane: templates/scripts/orchestrator.js, templates/scripts/qa/orchestrator-lib.js, orchestrator-worker.js, orchestrator-store.js, runtime-invocation-lib.js, new orchestrator-verify.js, orchestrator-preflight.js, artifact-verify-lib.js, worker-adapter.js, vendor bundles, factory-view.js.
- Shared gates and scaffold: templates/scripts/qa/check-product.js, check-qa-plan.js, feature-scaffold.js, diagnosis-lib/check-diagnosis consumers.
- Global hooks: contrib/agy-global/agent-harness-freshness/hooks/freshness.js and contrib/global-plugins/harness-freshness.ts.
- Tests under tests/, package.json scripts/devDependencies, docs and CHANGELOG.
- Cross-surface siblings: deployed scripts/ and scripts/qa/ copies are synced from templates; the agy and opencode hook twins both receive the worker-passive guard.

## Data-model / API impact

- Additive job fields in state.json: brief, designMode, outcome, code, blocker, answers, autonomy, repair counters, landedSha, lease metadata.
- Additive CLI commands/options: orchestrator retry, run --unattended, run --daemon/--interval, take --accept-empty-brief; new deterministic verifier/preflight modules.
- No schema migration, no database change, no new public network API.
