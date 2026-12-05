# F-111 — plan

## Value-first sequence

1. **Make the re-run trustworthy.** A second `finalize` must not fail on a
   tail it already committed; the operator gets the "safe to re-run" contract
   the command advertises.
2. **Keep the F-110 guarantee.** Only untracked/ignored tail files are treated
   as commit-worthy; the dogfood `/.agents/` force-add path still runs.
3. **Prove it with the existing oracle.** The red idempotence test in
   `tests/agent-harness.test.js` must go green without weakening it, and the
   F-110 tail fixtures must stay green.

## Product concepts applied

- **Honest failure.** The old re-run failed on a false premise ("tail present
  means tail pending"); the fix makes the condition match what git will commit.
- **Evidence survives.** Tail files that are already tracked are history, not
  new work; only files git cannot see still need an explicit commit.
- **One control plane.** The change stays inside `finalize`; no new command and
  no second staging path.

## Steps

1. `templates/scripts/finalize.js` (+ deployed byte-identical copy): count a
   tail file as commit-worthy only when `isUntracked` sees it.
2. Verify: the idempotence test, the F-110 tail fixtures, and `test:qa-plan`.
3. Finalize once; confirm CI green on the landed SHA.

## Risks & rollbacks

- A tracked-but-modified tail file is still commit-worthy through the normal
  `git status` dirty list, so it is not dropped.
- Rollback: restore the presence-only filter (which fails idempotent re-runs).

## Out of scope

- Changing force-add semantics for ignored files, the board service, or the
  ship/CI wait.
