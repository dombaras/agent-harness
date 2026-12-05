# F-109 — diagnosis

status: confirmed
symptom: ci-uat-never-observed
confidence: high
owner: orchestrator
falsifier: self-review (read-only; no separate persona run in this bounded context)

## Observed vs expected

- Observed: `heal sources` reports `ci`/`uat` as `artifact=never signal=none (missing)` on an `heal init` repo, however often the heal timer fires.
- Expected: an enabled source with a producer is refreshed on the heal timer, so its artifact becomes fresh (or a failed observation is reported), never permanently missing.
- Reported by / evidence pointer: `node scripts/heal.js sources` run 2026-12-05 on this repo; `templates/scripts/qa/heal-init.js:66` ExecStart text.

## Evidence

| # | Evidence | Source (file:line / command / log) | Supports |
|---|---|---|---|
| 1 | ci/uat enabled but artifact never written | `node scripts/heal.js sources` → `artifact=never` for both | symptom is real |
| 2 | only scheduled command is `heal run` plus doctor | `templates/scripts/qa/heal-init.js:66` | no producer is ever invoked |
| 3 | both producers write a valid artifact when invoked | `node --test tests/heal.test.js` (ci/uat producer tests) | producers are not broken |
| 4 | reader path matches producer output path | `templates/scripts/heal.js:425-431` reads `.agents/qa-runs/{ci,uat}/latest.json`; producers write the same | reader path is not the fault |
| 5 | policy enables both sources | `templates/.agents/heal.json:4` | policy is not the fault |

## Candidate causes

| # | Cause | Likelihood | Discriminating test | Result |
|---|---|---|---|---|
| 1 | Reader asks for a path/schema the producer never writes | low | compare reader path with producer output in tests | refuted |
| 2 | Producer scripts are broken | low | run the 0.9.0 producer contract tests offline | refuted |
| 3 | Nothing scheduled ever runs the producers | high | inspect `renderHealUnits` ExecStart for a producer invocation | confirmed |
| 4 | Policy does not enable ci/uat | low | read `templates/.agents/heal.json` sources | refuted |

## Ruled out

| Cause | Why ruled out | Evidence |
|---|---|---|
| Reader path/schema mismatch | reader and producer agree on `.agents/qa-runs/{ci,uat}/latest.json`; fixture tests read them | `templates/scripts/heal.js:425-431`; `tests/heal.test.js` |
| Broken producers | 0.9.0 producer tests write `ci-artifact/1` and `uat-artifact/1` offline | `tests/heal.test.js` producer tests |
| Policy disabled ci/uat | both listed in `sources` | `templates/.agents/heal.json:4` |

## Falsification

- Reviewer: self-review (read-only; bounded context — no separate falsifier dispatch)
- Strongest alternative: the producers do run but fail silently (missing `gh`, auth, network, unconfigured UAT), leaving no artifact.
- Test that separates it: inspect the only scheduled command — `heal run`; it never spawned a producer before this change, and the heal logs contain no producer invocation.
- Outcome: weakened — the alternative would matter only after a producer is invoked; it cannot explain the first missing artifact.
- Residual uncertainty: a `gh`/network failure will now be visible as a failed producer result and still writes nothing (fail-open).

## Outcome oracle

- Before (red): `node scripts/heal.js sources` shows `ci`/`uat` `artifact=never`; `producerRefreshPlan` lists both with reason `missing`.
- After (green): `heal run --refresh-sources` invokes the enabled producer; with a producer on disk the artifact exists and the next plan is empty; a missing producer reports `producer-missing` without writing. Covered by `tests/heal.test.js::F-109 ...` and the `--refresh-sources` ExecStart assertion in `tests/heal-deploy.test.js`.
- Command / observation: `node scripts/heal.js run --refresh-sources` plus the two tests above; environment: local worktree; independent owner: QA runner.
