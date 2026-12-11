# F-155 — plan

status: planned

## Value-first sequence

1. Make the take button truthful for the operator: the clean-tree check ignores
   only the intake-owned doc paths, so the feature actually enters the factory.
2. Protect the board from partial failures: validate first, claim second, so a
   refused take cannot leave a row In progress with no job.
3. Make the next failure actionable: write the reason to stderr so the console's
   422 response carries the real cause.
4. Lock the behavior with a regression test that exercises a tracked `.agents/`
   tree (the existing fixture gitignored it and hid the bug).

## Product concepts applied

- Truthful control surfaces: a button that says "take" must either take or say
  why not, never leave a half-claimed row.
- Fail visibly, not generically: the reason travels on the channel the console
  reads.
- The smallest safe slice: exclude only the paths take itself writes; unrelated
  dirt keeps blocking.
