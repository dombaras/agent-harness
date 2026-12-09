# F-131 — plan

status: planned

## Value-first sequence

1. **Slice A — `take` intake (smallest shippable value).** One deterministic command claims the board row, creates the feature worktree, scaffolds the docs, writes the handoff, derives owned globs from the plan, and enqueues. If an artifact is missing, it prints the exact missing path and author persona. Value: the operator can turn any eligible row into runnable queue work with one command; the four manual preconditions disappear without weakening the gate.
2. **Slice B — design phase workers.** Add phase-scoped persona jobs for product intent, technical scope (high risk), plan, and QA plan. Each worker writes only its artifact; `advance` runs the matching gate and creates the next phase. Value: the doc chain is authored consistently and no human has to dispatch four personas by hand.
3. **Slice C — `run` loop: implement → verify → land.** A bounded loop admits, runs the builder, runs independent verification at the tier declared by the QA plan, retries only with a changed hypothesis, and hands the result to the single lander. Value: a queued, designed row reaches `main` without the operator babysitting each transition.
4. **Slice D — deploy confirmation.** After a green landing, a deploy job observes the CI-triggered UAT deploy, runs data hygiene, and records `deployed` before `done`. Failure quarantines the job and pauses the scheduler. Value: "done" means live on UAT, not merely merged.
5. **Slice E — unattended mode and approvals.** Add `run --unattended`, the optional high-risk plan approval gate, durable resume, and the operator runbook. Value: a row can be left running overnight; the operator handles only approvals, funds stops, and quarantines.

## Phase contract

| Phase | Resource | Worker | Writes | Advance gate |
|---|---|---|---|---|
| intake | light | deterministic | board, worktree, docs, handoff | row In progress; scaffold present; worktree clean |
| product | light | product-manager | `intent.md` | `test:product` shape passes |
| scope | light | system-architect (risk high) | `scope.md` | file present; blast-radius decision recorded |
| plan | light | planner | `plan.md` + owned table | `test:product` passes; owned globs non-empty |
| qa-plan | light | qa-architect | `.agents/qa-plans/<id>.md` | `test:qa-plan` shape passes |
| implement | code | builder | code in worktree | reproduce-first test + scoped gate green |
| verify | heavy | qa-runner | evidence in handoff | declared tier green; independent owner recorded |
| land | landing | deterministic | `main` | `finalize` exit 0 + CI green |
| deploy | deploy | deterministic | UAT | deploy run success + data hygiene |
| done | light | deterministic | board + handoff | row archived; journal `done` |

## Technical design

### Intake is a deterministic transaction

`take` runs in this order, with each step idempotent:

1. Read the canonical board row and refuse archived, frozen, or dependency-blocked rows with a named reason.
2. Claim the row (`Open`/`Queued` → `In progress`) and point `Handoff` at `.agents/handoffs/<id>.md`.
3. Create or reuse the feature worktree from `origin/main`; record `worktree`, `branch`, and `baseSha` on the job.
4. Scaffold the doc chain with the existing `feature-scaffold.js`, then create the handoff checkpoint.
5. Dispatch the author personas (Slice B) or return the dispatch plan when running interactively.
6. Derive `owned` from the plan's owned table and call the existing ownership command.
7. Validate the enqueue preconditions **in the worktree** and create the `implement` job.

The key change is step 7: `enqueue` gains `--worktree <path>` and validates clean tree, HEAD, handoff, QA plan, and owned globs at that path, storing it on the job. The current validation logic is reused, not replaced.

### One pure phase decision

`orchestrator-lib.js` gains a pure `nextPhase(job, artifacts, options)` that returns one of:

- `{ action: "run", phase, persona, gate, reason }`
- `{ action: "wait", code, reason }`
- `{ action: "done", reason }`
- `{ action: "refuse", code, reason }`

It reads only: the job's phase/state, the artifact presence passed in by the CLI, the dependency map, and the pause/capacity context. That keeps the state machine testable with a fake clock and no filesystem.

`orchestrator advance` binds the pure decision to real files and the journal. It never runs two phases at once and never creates a duplicate job for the same `(feature, phase)`.

### Persona-scoped workers, not persona impersonation

Extend the shared invocation contract with an optional `agent` field:

```
opencode run --agent <persona> -m <model> <prompt>
```

Each phase has its own bounded prompt and write scope:

- `product` may write only the feature's `intent.md`.
- `scope` may write only the feature's `scope.md`.
- `plan` may write only the feature's `plan.md`.
- `qa-plan` may write only `.agents/qa-plans/<id>.md`.
- `implement` keeps the existing builder prompt but adds the plan's owned globs and the QA plan's acceptance tests.
- `verify` runs the declared tier and writes evidence into the handoff; it never edits product code.

A worker whose diff escapes its declared write scope is marked `failed` with `scope_violation`; it cannot advance. The existing `workerPlan` admission checks (flag, state, runtime, capacity, lease, worktree) are reused unchanged.

### The run loop

`orchestrator run [--feature <id>] [--max-steps N]` is a bounded, resumable loop:

```
advance -> admit -> work -> advance -> ...
```

- It stops on a human gate, a pause, a quarantine, capacity pressure, or `--max-steps`.
- Every iteration writes one journal event; a crash between steps leaves a recoverable state.
- The lander and deploy phases are serialized by the existing land lock and machine-wide heavy lock.
- `run --dry-run` prints the same decisions without claiming or spawning.

### Deploy is observed, not reinvented

UAT deploy already triggers from CI success on `main`. The deploy phase:

1. Resolves the landed SHA from the journal.
2. Waits (bounded) for the UAT workflow run and the health endpoint using the existing waiter.
3. Runs `test:data-hygiene -- --env uat`.
4. Records `deployed` and then `done`; failure records `deploy_failed` and pauses.

Production is never called. The deploy worker refuses any target other than `uat`.

### Journal compatibility

`state.json` gains additive fields and `version: 2`. `readState` accepts v1 jobs unchanged. The only behavioral migration is: a job already `landed` with no deploy fields gets a deploy job on the next `advance`, so existing pilot jobs are not stranded.

## Dispatch and ownership

| Slice | Owner persona | Owned surface |
|---|---|---|
| A | main orchestrator + qa-architect | `scripts/orchestrator.js`, `scripts/qa/orchestrator-store.js`, tests |
| B | system-architect + planner + qa-architect | `scripts/qa/orchestrator-worker.js`, `scripts/qa/runtime-invocation-lib.js`, tests |
| C | main orchestrator + qa-architect | `scripts/qa/orchestrator-lib.js`, `scripts/qa/orchestrator-worker.js`, tests |
| D | devops-engineer + main orchestrator | deploy wait/hygiene, tests, docs |
| E | planner + docs | approval gate, runbook, changelog |

Each slice ends with its own gate, so a slice can land before the next starts.

## Product concepts applied

- **No dead-ends** — every blocked state names the missing artifact, persona, or operator action.
- **Progressive disclosure** — `status` shows one line per job; the journal holds the full attempt history.
- **Human gate only where irreversible** — high-risk plan approval and production deploy; everything else is automatic.
- **Smallest useful slice** — Slice A alone removes the manual prerequisite wall and is shippable on its own.
- **Auditability over magic** — the journal and handoff, not a model transcript, are the record of what happened.

## Risks and mitigations

- **Autonomy hides a bad design.** Mitigate with the high-risk plan approval gate, the independent verify phase, and the existing QA-plan oracle.
- **A worker edits outside its scope.** Mitigate with declared write scopes, diff-scope checks, and the existing per-feature worktree isolation.
- **Deploy flakiness blocks the queue.** Mitigate with a bounded waiter, a named `deploy_failed` state, and a pause instead of a retry loop.
- **Context growth in the orchestrator.** Mitigate with one bounded phase per worker, journal-driven resume, and a handoff checkpoint at each phase boundary.
- **Two schedulers drift.** Mitigate by keeping all decisions in the pure library and reusing the existing store, worker contract, and land lock.
