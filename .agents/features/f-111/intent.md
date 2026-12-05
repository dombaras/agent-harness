# F-111 — finalize is a true no-op on a re-run

## Actor(s)/Who

- The solo operator (or the autonomous loop) that invokes `finalize` again after
  a landing, for example to confirm CI or to retry after a red run.

## Need/Why

`finalize` is documented as safe to re-run. On CI run `47556058633` the
idempotent re-run exited 1: the feature tail was already committed, but the
presence check still treated it as pending work and tried to make an empty
commit.

## Outcome

A re-run whose only tail files are already tracked and unchanged skips the
commit step cleanly and continues to the ship/CI step, so "safe to re-run"
is true for the tail as well as for the board row.

## Acceptance criteria (list)

- Given a feature whose handoff, QA plan, and feature docs are already
  committed and unchanged, a second `finalize` exits 0 with no empty commit.
- Given an untracked or ignored tail file, `finalize` still commits it (the
  F-110 force-add behavior must not regress).
- Given the deployed and template `scripts/finalize.js`, the two copies remain
  byte-identical.
- The existing idempotence assertion is not weakened or skipped.

## Boundaries

- In scope: the commit-worthy test for the tail and the regression evidence.
- Out of scope: `stageTail`'s blocked-path policy, the board write, and the
  ship/CI sequencing.
