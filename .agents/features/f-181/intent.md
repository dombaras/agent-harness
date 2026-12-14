# F-181 — intent

status: proposed

## Actor(s)

Operators running the parallel feature orchestrator unattended (overnight or multi-feature batches), and the backlog rows they queue for autonomous delivery.

## Need

Today the orchestrator treats a worker's process exit code as success even when the agent returned a blocked result or nothing usable, never verifies the authored artifact or diff scope, and spawns workers into unprepared worktrees where global freshness hooks can interrupt them. A bug/incident/fix row is scaffolded with a diagnosis stub that no step fills, so it cannot land. Crashed jobs keep their builder slot forever, one job's failure aborts healthy siblings, and `run` reports success when nothing moved. Operators need the orchestrator to decide readiness from deterministic evidence, prepare its own workspace, repair bounded failures, and run a hands-off factory loop safely.

## Outcome

A queued row can go from board intake through tier-sized design, implementation, deterministic verification and policy-gated landing without an operator in the loop for low-risk T0/T1 work, while high-risk T2/T3 work parks for approval. Blocked, malformed, placeholder or out-of-scope worker output can never reach `ready`; recoverable failures self-heal within a bounded budget; crashes, stalls and quota windows are reclaimed rather than deadlocking or spinning.

## Acceptance criteria

- Deterministic evidence is the sole readiness oracle: untouched scaffolds, placeholder sections, missing artifacts, out-of-scope diffs, hardcoded T3/deny-floor edits and weakened tests are rejected; valid artifacts with missing or malformed worker JSON still reach `ready`.
- Preflight validates worktree, branch, clean state, worktree lease, harness freshness and brief before any take mutation or worker spawn; global freshness hooks stay passive when `AGENT_HARNESS_ORCHESTRATOR_WORKER=1`.
- Prompts carry the board brief, acceptance criteria, owned paths, prior artifacts and the two-tier unattended ambiguity policy; structured finish payloads are advisory; malformed or empty-attempt `needs_input` payloads are repaired or rejected.
- Design uses a single `spec` session for low-risk T0/T1 non-bug rows and inserts a `diagnose` step for `kind: bug|incident|fix`; the resulting diagnosis passes `test:diagnosis`.
- Bounded repair loops self-heal design placeholders, verify gate failures (requiring a changed diff hash) and localized owned-file rebase conflicts; exhausted budgets stop with a named outcome.
- `orchestrator retry --feature <id> [--answer "..."]` resumes failed/quarantined jobs, preserving the blocked step and recording operator answers.
- `orchestrator run --unattended` auto-takes eligible queued rows, auto-lands verified T0/T1 work outside the hardcoded T3 floor, parks T2/T3 work for approval without blocking siblings, and exits 2 on no progress.
- Crash recovery reclaims orphaned `running`/`admitted` jobs via birth-token leases; `--daemon` runs under a lease, wakes `retry_wait` jobs and handles SIGINT/SIGTERM cleanly.
- Worker processes run in their own process group with a stall watchdog; state validation backs up corrupt state; event logs rotate non-destructively across five files; attempt traces are stored separately.
- Zero target-repo install: vendored zod v4 and picomatch bundles work in a freshly initialized repo with no node_modules.

## Boundaries

- In scope: the orchestrator control plane, worker/preflight/verify/store helpers under templates/scripts and their deployed scripts/ copies, contrib freshness hooks, vendor bundles, docs and tests.
- Out of scope: the node:sqlite/Postgres transactional store migration, bwrap sandboxing, cross-family LLM evaluator, autonomous production deploys and autonomous landing of T2/T3 work.

## Open questions

- None blocking; operator decisions on vendoring, unattended scope, ambiguity policy and design sizing are recorded in plan.md.
