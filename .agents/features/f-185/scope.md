# F-185 — scope

status: scoped

## Technical constraints

- Templates are the source of truth; deployed `scripts/` copies stay byte-identical.
- `runtime-invocation-lib.buildRepairInvocation` stays unchanged because heal tests pin its exact argv.
- Zod v4 and picomatch remain vendored bundles; no target-repo install is introduced.
- State validation stays additive (`.loose`) so legacy partial journal fixtures remain readable.

## Blast radius

- Worker and invocation plumbing: `templates/scripts/qa/orchestrator-worker.js` and `templates/scripts/qa/runtime-invocation-lib.js` plus deployed copies.
- Store and take/preflight boundaries: `templates/scripts/qa/orchestrator-store.js` and `templates/scripts/orchestrator.js` plus deployed copies.
- Gates and tooling: `templates/scripts/qa/check-qa-plan.js`, `templates/scripts/qa/check-heal-sources.js` and `tools/build-vendor.mjs`.
- Tests and documentation: orchestrator, runtime-invocation, live-proof and outcome-oracle suites, feature docs and `CHANGELOG.md`.

## Data-model / API impact

- Additive schemas: `JobBriefSchema`, `validateJobBrief`, `PreflightSchema` and the stricter additive `StateSchema`/`JobRecordSchema`.
- Additive tool behavior: `tools/build-vendor.mjs --check` and vendor checks inside `test:sources`.
- No database migration, no new network API and no change to existing repair argv shapes.
