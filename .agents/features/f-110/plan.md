# F-110 — plan

## Value-first sequence

1. **Stop losing the tail.** Generalize the handoff migration to the whole tail
   (handoff, QA plan, feature docs), so one `finalize` call lands what the
   session produced.
2. **Cover the dogfood source checkout.** The root `/.agents/` deployment is
   ignored here, so detect ignored sources (`git status --ignored`) and stage the
   feature's own tail with `git add -f`.
3. **Keep the safe edges.** Never overwrite an existing destination, handle a
   case-only filename difference, and move untracked/ignored sources instead of
   leaving duplicate copies behind.

## Product concepts applied

- **Evidence survives.** A pruned worktree must not be the only home of a
  feature's design record.
- **One control plane.** The tail migration stays inside `finalize`; no second
  staging path and no new command.
- **Honest failure.** `tailFilesIn` only claims files whose id matches the
  feature; another feature's docs are never pulled in.

## Steps

1. `templates/scripts/finalize.js` (+ deployed byte-identical copy): add
   `tailFilesIn` (handoff, QA plan, recursive feature-doc files, id-normalized);
   add `syncTail` with case-insensitive destination matching and no-overwrite;
   add `forceAddTail`; make `isUntracked` accept `!!` ignored entries; treat an
   existing tail as commit-worthy in `main()`; export the helpers for tests.
2. `tests/finalize-tail.test.js`: shared-checkout migration, idempotence /
   case-insensitivity / no-overwrite, and the `/.agents/` ignore fixture.
3. `package.json`: wire the test into `test`, `test:quick`, and `lint`.
4. `CHANGELOG.md` (Unreleased): name the tail, the dogfood ignore, and the
   coverage.

## Risks & rollbacks

- A feature-doc directory that matches by `meta.json` but not by name is
  included; the id match is the same rule the feature resolver uses.
- A tracked source is copied, not moved, matching the old handoff behavior.
- Rollback: restore the call to handoff-only migration; `stageTail` behavior is
  unchanged for non-tail paths.

## Out of scope

- Changing `stageTail`'s blocked-path list or prune safety.
- Product-code staging, finalize/ship sequencing, or board writes.
