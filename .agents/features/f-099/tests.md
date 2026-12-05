# F-099 — tests

Owner: QA architect (authored by the orchestrator as fallback). Tier: T1.

## Suites

| Suite | Covers |
|---|---|
| `tests/orchestrator-worker.test.js` | `workerPrompt` bounds + no-land boundary; `workerPlan` refusals and 5a argv reuse; `runWorker` success, quota-only failover, technical stop; deployed/template parity |
| `tests/orchestrator-cli.test.js` | `orchestrator work` flag OFF, non-admitted refusal, success `admitted -> running -> ready`, failure `-> failed`, runtime/surface recorded |
| `tests/heal-deploy.test.js` | systemd heal service carries `--agent`; idempotent re-init; template/deployed parity |
| `tests/runtime-invocation.test.js` | shared 5a invocation/classification/parse contract |

## Red → green

- Before: no `orchestrator-worker.js`, `orchestrator work` unknown, timers had no
  `--agent`; the new tests fail (`not_admitted`/unknown command; `--agent`
  absent).
- After: `npm run test:orchestrator` and `npm run test:quick` pass, deployed and
  template copies are byte-identical, `npm run lint` parses every new file.

## Out of scope

- Live model parity is recorded out-of-band under `.agents/qa-runs/F-099/`
  (the 5b drill), not in this T1 suite.
- No auto-land: workers stop at `ready`; the single lander owns `finalize`.
