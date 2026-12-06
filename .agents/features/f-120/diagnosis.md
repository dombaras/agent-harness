# F-120 — diagnosis

status: confirmed
symptom: heal-status-blocked-reason-is-risk-rationale
confidence: high
falsifier: orchestrator (inline bounded review; falsifier persona not dispatched in this run)

## Observed vs expected

- Observed: `heal status` printed `blocked: device-e2e device-e2e failed (no high-risk path touched)`.
- Expected: the block line names why repair cannot proceed — mode (`observe`), tier not in `risk.auto_tiers`, or the escalation reason. The risk rationale ("no high-risk path touched") describes the risk classification; it is not a block reason.

## Evidence

| Observation | Evidence | Source pointer |
|---|---|---|
| Status renders the risk rationale as the block reason | live `node scripts/heal.js status` output after F-119 closed | `.agents/qa-runs/heal/state.json` item `heal-nightly-456109be` |
| The mapping uses `risk_reason` | `blocked_items: ... reason: it.risk_reason \|\| "escalated"` | `scripts/qa/heal-lib.js:915` (pre-fix) |
| Eligible's own refusal vocabulary already names the gates | `observe mode — no action may be attempted`; `tier T2 is not in risk.auto_tiers` | `scripts/qa/heal-lib.js:568-604` |

## Candidate causes

| # | Cause | Likelihood | Discriminating test | Result |
|---|---|---|---|---|
| 1 | `statusSummary` maps a blocked item's reason to `risk_reason` instead of the actual gate | high | pure `statusSummary` with a T2 item in observe mode: reason equals the risk rationale | confirmed |
| 2 | The item is escalated and its escalation reason is unavailable | low | escalated item with `outcome.reason`: status still shows the risk rationale | ruled out |
| 3 | The block predicate is wrong (item should not be blocked) | low | policy `auto_tiers: ["T0"]` + T2 item: predicate correctly true | ruled out |

## Ruled out

| Cause | Why ruled out | Evidence |
|---|---|---|
| Missing escalation reason | The defect reproduces on a `classified` item that was never escalated | new pure test |
| Wrong block predicate | `blocked` count is correct (1); only the reason text is wrong | new pure test |

## Falsification

- Reviewer: orchestrator (inline bounded review)
- Strongest alternative: the risk rationale is intentionally the block explanation for a low-risk item.
- Test that separates it: the same status already reports mode and tier elsewhere, and `eligible()` has precise refusal text; "no high-risk path touched" answers "was this risky?", not "why is it blocked?". A T2 item in observe mode is blocked by mode regardless of its risk rationale.
- Outcome: alternative rejected; the reason now names escalation, mode, or tier.

## Outcome oracle

- Before (red): `LIB.statusSummary` with a classified T2 item under `mode: observe` returns `blocked_items[0].reason === "no high-risk path touched"`.
- After (green): the same input returns `observe mode — no action may be attempted`; under `mode: auto` it returns `tier T2 is not in risk.auto_tiers`; an escalated item returns its `outcome.reason`.
- Command / observation: `node --test --test-name-pattern="status names the real block reason" tests/heal.test.js` (red before, green after); `npm run test:heal` green.
