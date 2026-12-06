# F-081 — plan

status: implementing

## Sequence

1. Extend the existing diff-scoped QA gate rather than add a second process
   gate: high-risk DoD and reference integrity both inspect the same changed
   feature docs.
2. High-risk means `meta.risk: "high"` or `meta.requiresLiveProof: true`.
   The check is forward-only — only features whose docs or QA plan are in the
   current diff are inspected, so legacy features are not retro-failed.
3. Require five live-proof fields (`command`, `observation`, `timestamp`,
   `environment`, `proves`) and three falsification fields
   (`strongest-alternative`, `discriminating-test`, `outcome`) in the QA plan.
4. Scan changed feature docs and QA plans for backticked repo-relative paths;
   a missing path fails unless a `waived-ref: <path> reason: ...` line waives it.
5. Prove the gate with red→green fixtures in `tests/live-proof-references.test.js`,
   then dogfood it on this very change (F-081 is `risk: high`).

## Contracts

- `templates/scripts/qa/check-qa-plan.js` and `scripts/qa/check-qa-plan.js` stay
  byte-identical (harness deploy parity).
- A placeholder value (`TODO`, `TBD`, `<...>`) never counts as a live proof.
- Reference integrity is scoped to `intent|scope|plan|tests|diagnosis` docs and
  QA plans; it never scans arbitrary repository markdown.

## Risks

- False positives from prose paths: the scan only accepts backticked tokens with
  a slash or a known file extension, and an explicit waiver exists.
- Forward-only scope leaves old plans unchecked by design; the postmortem lesson
  is enforced from the next change onward.

## Product concepts applied

- **Trust is a feature:** the gate makes "proven on the real surface" a
  mechanical part of done, not a reviewer's memory.
- **No silent failure:** a missing live proof, missing falsification, or dangling
  referenced path is named with the exact fix, never collapsed into a generic
  failure.
- **Progressive disclosure:** the live proof is five fields in the existing QA
  plan; no second artifact or process is introduced.
- **Reversibility:** the check is forward-only and waivable per path, so legacy
  work is not blocked and a deliberate future reference can be recorded openly.
