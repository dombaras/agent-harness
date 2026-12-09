# F-131 — tests

status: planned

Intent-level acceptance tests. The per-change coverage plan lives in
`.agents/qa-plans/F-131.md`; this file does not duplicate it.

## Acceptance tests

1. **Intake refuses ineligible rows.** Archived, frozen, dependency-blocked, and already-taken rows exit 2 with a named reason and create no job.
2. **Intake satisfies enqueue.** An eligible row yields In progress, a worktree, the doc chain, a handoff, owned globs, and one queued `implement` job. A second `take` is a no-op.
3. **Missing artifact blocks before code.** A row without a plan or QA plan cannot create an `implement` job; `advance` names the exact file and persona.
4. **Diagnosis gate holds.** A `bug` row without a confirmed diagnosis and falsification block never reaches `implement`.
5. **Phase order is enforced.** `advance` creates exactly one next-phase job and refuses a skipped phase.
6. **Verification is independent.** A red declared tier leaves the job in `retry_wait`; an identical retry without a changed hypothesis is refused; the budget quarantines instead of looping.
7. **Landing is single.** A failed `finalize` marks `land_failed` and creates no deploy job; success reaches `landed` and creates exactly one deploy job.
8. **Deploy is confirmed.** UAT deploy success plus data hygiene reaches `deployed` then `done`; a failed deploy reaches `deploy_failed` and pauses.
9. **Resume is safe.** Killing the loop after any phase and re-running resumes at the first incomplete phase without duplicating a job or repeating a completed phase.
10. **Production is never automatic.** A deploy request for any target other than UAT exits 2 with `production_gate`.
11. **Scope is enforced.** A worker diff outside its owned globs is rejected with `scope_violation`.

## Minimal tier

- Tier 1 (`npm run test:quick`) for the pure state machine, store compatibility, and CLI contract.
- The focused suite for intake/advance is added to the `test:orchestrator` script so it is never orphaned.
- No device/browser/API tier is required: F-131 changes the harness control plane, not the app surface.
