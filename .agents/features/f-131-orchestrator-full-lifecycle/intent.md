# F-131 — Orchestrator takes a board item end-to-end

status: proposed

## Actor(s)

- **Operator** — the solo developer who files a backlog row and wants it shipped without manually driving every hand-off.
- **Orchestrator session** — the bounded agent that must turn a row into design docs, a build, a verified landing, and a confirmed UAT deploy.
- **Reviewer / human gate** — the person who approves a high-risk plan and any production deploy.

## Need

The orchestrator is currently a queue for work that is already designed. A board row becomes runnable only after someone creates a feature doc chain, a handoff, a QA plan, and owned globs, then enqueues. The missing capability is the intake and phase sequencing around the queue — not the queue mechanics.

## Outcome

One command — `orchestrator take <id>` — turns any eligible board row into a bounded, resumable pipeline. It claims the row, creates an isolated worktree, scaffolds and authors the design docs, satisfies the enqueue preconditions, runs implementation and independent verification, lands through the single lander, confirms the UAT deploy, and closes the row. Every phase is journaled; the operator is interrupted only at declared human gates or when a job is quarantined.

## Acceptance criteria

- Given an Open P2 feature row with no docs, `take` produces an In-progress row, a feature worktree, `meta.json`, `intent.md`, `plan.md`, `tests.md`, a high-risk `scope.md` when applicable, a QA plan, a handoff, owned globs, and a queued `implement` job — with no manual file authoring by the operator.
- A `bug`/`incident`/`fix` row cannot reach `implement` without a confirmed diagnosis and a falsification block.
- `orchestrator next` / `run` advances phases in order; every transition carries a machine-readable reason and re-running it is idempotent.
- The builder never lands. The single lander runs `finalize`; a red CI or failed UAT deploy leaves the job not-done and names the failing phase.
- After a crash or restart, the pipeline resumes from the journal and artifacts without repeating a completed phase.
- UAT deploy is confirmed (deploy run success plus data hygiene) before `done`; production deploy is never automatic.
- Re-running `take` on an already-taken row is a no-op or reports the exact missing prerequisite, never a second job.

## Boundaries

- In scope: rows on the canonical board; the existing opencode/agy runtimes; this repository's stack and gates.
- Out of scope: production deploy automation, multi-repo orchestration, changing the board service protocol, or letting any worker push to `main`.

## Open questions

- Should a high-risk plan require an explicit operator approval before `implement` by default, or only when `approvals.plan` is enabled in `.agents/orchestrator.json`?
- Should the board row close at CI green (current `finalize --defer-archive` behavior) or at UAT-deploy confirmation?
