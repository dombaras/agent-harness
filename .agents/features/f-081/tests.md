# F-081 — tests

## Coverage

- `templates/scripts/qa/check-qa-plan.js` -> `tests/live-proof-references.test.js`
- `scripts/qa/check-qa-plan.js` -> template/deployed parity check
- `tests/live-proof-references.test.js` -> `npm test`, `npm run test:quick`

## Cases

- Green: high-risk feature with all live-proof/falsification fields and existing
  references exits 0.
- Red: missing `## Live proof` exits 1 and names the missing `command` field.
- Red: missing `## Falsification` exits 1 and names the missing
  `strongest-alternative` field.
- Red: a changed doc naming a missing path exits 1 with the path in the message.
- Regression: the existing outcome-oracle and diff-coverage behavior is
  unchanged (`tests/outcome-oracle.test.js` stays green).

## Live proof

A real run is recorded in the F-081 QA plan (`.agents/qa-plans/f-081.md`) and
must be re-run before landing.
