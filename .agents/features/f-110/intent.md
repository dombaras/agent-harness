# F-110 — land the whole feature tail

## Actor(s)

- The solo operator who runs persona dispatches and then one `finalize` call to
  close a feature.

## Need

A persona can write the feature docs, QA plan, or handoff outside the file set
`finalize` stages, and this dogfood source checkout ignores its root `/.agents/`
tree. The result was silent loss: the landing commit omitted the docs and the
post-land prune made it permanent.

## Outcome

`finalize` moves every untracked tail file for the feature — handoff, QA plan,
and the whole feature-doc directory — into the landing checkout and force-adds
it before staging, even when `/.agents/` is ignored. The landing commit carries
the complete documented feature.

## Acceptance criteria

- Given untracked feature docs, a QA plan, and a handoff in another checkout and
  no copies in the landing checkout, the tail sync migrates all of them.
- Given an existing destination copy, it is never overwritten (including a
  case-only filename difference on a case-sensitive filesystem).
- Given a root `/.agents/` ignore rule, `forceAddTail` stages the feature's own
  tail and `syncTail` moves an ignored source instead of duplicating it.
- The template and deployed `scripts/finalize.js` remain byte-identical.

## Boundaries

- In scope: tail detection, migration, and force-add; the regression tests.
- Out of scope: `stageTail`'s blocked-path allowlist, the prune safety rules,
  product-code staging, and finalize/ship sequencing.
