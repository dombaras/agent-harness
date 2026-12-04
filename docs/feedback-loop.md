# Feedback learning and measurement

The feedback loop turns resolved incidents into reusable, reviewable guidance and
measures whether the loop is improving outcomes. The CLI entry point is
[`templates/scripts/feedback.js`](../templates/scripts/feedback.js#L807); the
learning commands are bound in
[`feedback-learn.js`](../templates/scripts/qa/feedback-learn.js#L23).

## Capture a lesson

Before `resolve` or `verify --result pass` can close an item, the default policy
requires a lesson containing cause, fix, and a guard that names an existing
regression-test/gate path or an executable command. Product and security fixes
also require an existing regression-test file, supplied with `--regression-test`
or by using that file as the guard. Record a lesson separately while verifying
with `feedback.js lesson`; a successful verification or resolve can also capture
it inline. See
[`feedback-learn.js:27-58`](../templates/scripts/qa/feedback-learn.js#L27) and
[`feedback.js:735-783`](../templates/scripts/feedback.js#L735).

## Curate the playbook

Use `feedback.js playbook list|show|promote|validate` to inspect and maintain
`.agents/memory/feedback-playbook.md`. A promotion needs a human reviewer
(`--by`) or a second confirming occurrence. Entries use
`[feedback:<source>:<sig8>]` markers, are validated for required lesson/review
fields, capped at 50 by default, and expire after 180 days by default; promotion
prunes expired entries and renders within the cap. The policy defaults are in
[`feedback-lib.js:65-107`](../templates/scripts/qa/feedback-lib.js#L65), and
playbook parsing/validation/upsert is in
[`feedback-playbook.js`](../templates/scripts/qa/feedback-playbook.js#L16).

## Evaluate and measure

`feedback.js eval` checks the committed fixture truth table and three deliberate
mutation probes: infrastructure misclassified as product work, a flake
misclassified as a fix, and high-risk work allowed to auto-run. All probes must
be caught for success; see
[`feedback-eval.js:15-50`](../templates/scripts/qa/feedback-eval.js#L15).

`feedback.js report` exposes outcome and learning measures: `auto_fix_rate`,
`false_fix_rate`, `escalation_rate`, `capture_rate`, `cost_per_fix`,
`recurrence_7d`, `recurrence_30d`, `lessons`, `playbook_ready`, and
`top_signatures`. Their definitions and calculation are maintained in
[`feedback-lib.js:988-1059`](../templates/scripts/qa/feedback-lib.js#L988);
the CLI presentation is in
[`feedback.js:825-844`](../templates/scripts/feedback.js#L825).

## Bounded health and checks

`orient` includes one `· health <status>` summary with at most three reasons;
`agent-harness doctor` includes a bounded feedback snapshot, and
`npm run doctor:check` runs the doctor artifact check. See
[`orient.js:234-257,989-1002`](../templates/scripts/orient.js#L234) and
[`doctor-artifact.js:116-139`](../templates/scripts/qa/doctor-artifact.js#L116).
The feedback gate exercises fixtures/probes, lesson and playbook contracts,
health, and warns rather than failing when no feedback ledger exists. See
[`docs/gates.md`](gates.md#testfeedback--feedback-loop-contract-gate) and
[`check-feedback.js:467-604`](../templates/scripts/qa/check-feedback.js#L467).

For the implemented coverage map and test-design record, see
[`F-069 QA plan`](../.agents/qa-plans/F-069.md).
