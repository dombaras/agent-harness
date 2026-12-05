# F-112 — plan

## Value-first sequence

1. **Make doctor truthful again.** A checkout whose bytes match the templates
   must report zero drift, so the heal loop stops chasing a phantom fix.
2. **Make `update` self-repair the manifest.** A stale manifest is material:
   repair only `.harness.json` and commit it, without rewriting matching files
   or touching unrelated project work.
3. **Make the nightly verdict use a real timestamp.** Reuse the first-parseable
   contract the shipped artifact already documents, so a run-id `stamp` cannot
   produce a false stale failure.
4. **Protect the true no-op.** Project-owned keys stay excluded, so ordinary
   project edits do not turn every update into manifest churn.

## Product concepts applied

- **Honest failure.** A no-op must mean "nothing to do", not "I refused to
  record what I saw"; a freshness check must read a date, not a truthy id.
- **Evidence survives.** The manifest is the deployed-state record; repairing it
  is how the next doctor run tells the truth.
- **One control plane.** Both fixes stay in `bin/agent-harness.js`; the artifact
  and drift skip list already define the contract.

## Steps

1. Add red tests in `tests/agent-harness.test.js`: stale manifest refresh,
   project-owned no-op, first-parseable nightly timestamp.
2. Implement `manifestIsStale` + `PROJECT_OWNED_MANIFEST_KEYS` and fold it into
   `nothingToUpdate`; replace the first-truthy timestamp pick with first-parseable.
3. Verify the three new tests, then the scoped tier; write the QA plan and
   CHANGELOG.
4. Finalize once; confirm CI green on the landed SHA.

## Risks & rollbacks

- Manifest-only repair must stage only `.harness.json`; the existing test keeps
  unrelated untracked files out of the harness commit.
- A key that disappears from the template set counts as stale (doctor walks the
  recorded keys); the manifest is rewritten rather than doctor being weakened.
- Rollback: restore the old no-op predicate and the old timestamp order.

## Out of scope

- Changing the hash algorithm, the drift skip list, heal policy, or the board
  service.
