# F-124 — diagnosis

status: confirmed
symptom: nightly device-e2e failure never resolves when the mobile tier is absent
confidence: high
falsifier: orchestrator (inline bounded review; independent persona not dispatched)

## Observed vs expected

- Observed: `heal status` permanently reports `1 open · 1 blocked` for `heal-nightly-456109be` — nightly `device-e2e` failed with `adb is not runnable (ENOENT)` on 2026-12-05, while every later nightly reports the phase under `skipped` (`mobile-e2e tier not present`) and never reruns it.
- Expected: once nightly positively reports the phase is not applicable because the repo has no mobile tier, the stale failure closes with a "not applicable" outcome, so `heal status` reflects only live signals.
- Reported by / evidence pointer: `node scripts/heal.js status`; `.agents/qa-runs/heal/state.json` item `heal-nightly-456109be`.

## Evidence

| # | Evidence | Source (file:line / command / log) | Supports |
|---|---|---|---|
| 1 | device-e2e ran and failed at preflight (`adb` ENOENT) | `.agents/qa-runs/nightly/2026-12-05T1621/report.json` | the original real failure |
| 2 | later nightlies skip device-e2e as `mobile-e2e tier not present` | `.agents/qa-runs/nightly/2026-12-05T1734/report.json`, `.agents/qa-runs/nightly/latest.json` | the phase is not applicable here |
| 3 | the item has stayed `classified` since 2026-12-05 | `.agents/qa-runs/heal/state.json` item `heal-nightly-456109be` | it never resolves |
| 4 | resolutions are read only from `report.phases` that passed; `report.skipped` is ignored | `scripts/qa/heal-sources.js:327` `nightlyResolutions()` | cause 1 |
| 5 | closing always words the outcome as "passed" | `scripts/heal.js:645` `resolveItems()` | the reason needs to carry "not applicable" |
| 6 | nightly only runs device-e2e when a mobile flow matrix exists; this repo never tracked one | `scripts/nightly.js:159` `hasMobileTier()`; `git log --all -- scripts/qa/mobile-e2e/flows/matrix.yaml` (empty) | the skip is permanent, not transient |

## Candidate causes

| # | Cause | Likelihood | Discriminating test | Result |
|---|---|---|---|---|
| 1 | `nightlyResolutions` ignores the explicit absent-tier skip, so the old failure can never resolve | high | call `nightlyResolutions` with a pass report whose `skipped` names device-e2e `mobile-e2e tier not present`: returns no resolution | confirmed |
| 2 | nightly still runs and fails device-e2e every night | low | current `latest.json` lists device-e2e under `skipped`, not `phases`; item `occurrences` stops at 2026-12-05 | ruled out |
| 3 | the heal signature changed, so the old item can never match a fresh failure | low | item id/signature unchanged; no new device-e2e item exists; `last_seen` is 2026-12-05 | ruled out |

## Ruled out

| Cause | Why ruled out | Evidence |
|---|---|---|
| Nightly still failing | recent reports have `verdict: pass` and no device-e2e failure | `.agents/qa-runs/nightly/latest.json` |
| Signature mismatch | no duplicate item; the stale item is the same one first recorded on 2026-12-05 | `.agents/qa-runs/heal/state.json` |

## Falsification

- Reviewer: orchestrator (inline bounded review)
- Strongest alternative: a skipped phase must never close an old failure, because a skip proves nothing and could hide a real regression.
- Test that separates it: only the explicit, code-generated reason `mobile-e2e tier not present` is accepted as non-applicable; a generic skip (`tier not present`, not-wired gates) still resolves nothing. The phase is absent by configuration, and the resolution reason records why.
- Outcome: alternative rejected for the explicit absent-tier case; other skips remain non-resolving.
- Residual uncertainty: removing a tier to silence failures would close the signal; the outcome reason makes that visible, and a later run with the tier present opens a fresh signal.

## Outcome oracle

- Before (red): `nightlyResolutions` on a pass report with `skipped: [{name:"device-e2e", reason:"mobile-e2e tier not present"}]` returns no device-e2e resolution; `heal run` leaves the item `classified`.
- After (green): the same input returns a device-e2e resolution with a `not applicable` reason and a later timestamp; `heal run --no-repair` closes the item with that outcome.
- Command / observation: `node --test --test-name-pattern="absent mobile tier" tests/heal.test.js`; `node scripts/heal.js run --no-repair`.
- Environment / surface: nightly source reader in the heal loop.
- Independent owner: `nightlyResolutions` (pure resolver); integration assertion in `tests/heal.test.js`.

## Open questions

- none
