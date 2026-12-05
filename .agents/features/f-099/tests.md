# F-099 — tests

QA strategy, coverage map, test budget, oracle/owner, outcome oracle, and the
T1–T10 self-check live in the per-change plan: [`.agents/qa-plans/F-099.md`](../../qa-plans/F-099.md).

## Suites
- `tests/runtime-invocation.test.js` (green, wired `test:quick`/`test`/`lint`) — the shared 5a invocation contract extraction.
- `tests/heal-repair.test.js` (existing green) — re-pins the `heal-act` re-export (runtime choice / argv / quota classification / `dispatchT1`).
- `tests/orchestrator-worker.test.js` (new) — `workerPlan` admission matrix, `workerPrompt` bounds + finish schema, `runWorker` argv-array + quota-only failover.
- `tests/orchestrator-cli.test.js` (extend) — `work`: flag-off / wrong-state / capacity refusal, single-flight claim, `admitted→running→ready` vs `failed`, runtime/surface/attempt history (fake runtime binary).
- `tests/heal-deploy.test.js` (extend) — timer `--agent` (policy|explicit|auto), idempotent re-init, `heal sources` unchanged, template↔deployed byte parity.

## Verification
- Gates: `npm run lint && npm run test:quick && npm run test:orchestrator && npm run test:agy`, then `test:qa-plan`, `test:wiring`, `test:docs`, `test:product`.
- Live oracle (5b Done, not closed by units): dual-CLI red→green drill on `opencode` **and** `agy`, evidence `.agents/qa-runs/F-099/<runtime>-drill.json`, human-approval stop, no auto-land.
