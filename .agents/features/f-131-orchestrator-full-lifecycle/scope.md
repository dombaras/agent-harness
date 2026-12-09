# F-131 — scope

status: scoped

## Technical constraints

- The orchestrator CLI stays deterministic. LLM work happens only in bounded, phase-scoped workers; scheduling, admission, retries, and phase advance stay in `scripts/qa/orchestrator-lib.js`.
- The existing enqueue preconditions remain the safety contract: clean worktree, handoff, QA plan, and non-empty owned globs. F-131 **satisfies** them automatically; it never bypasses or weakens them.
- The journal in `.serve/orchestrator/state.json` is the source of truth and is control-root scoped. The feature worktree is a job field, not a second journal.
- One builder, one heavy verifier, one lander at a time. Design phases are `light` and may overlap across features.
- `finalize --defer-archive` remains the only landing path; the deploy phase observes the CI-triggered UAT deploy rather than re-implementing deployment.

## Blast radius

- `scripts/orchestrator.js` — new `take`, `check`, `advance`, `run`, and `deploy` commands; `enqueue` gains a validated `--worktree`.
- `scripts/qa/orchestrator-lib.js` — phase table, pure `nextPhase` decision, prerequisite checks, deploy states, ownership extraction contract.
- `scripts/qa/orchestrator-store.js` — additive journal fields (`step`, `artifacts`, `gate`, `worktree`, `deploy`) and v1 read compatibility.
- `scripts/qa/orchestrator-worker.js` — phase-to-persona prompt table, `--agent` support, verify worker, strict write-scope enforcement.
- `scripts/qa/runtime-invocation-lib.js` — optional `agent` in the invocation contract.
- `scripts/qa/feature-scaffold.js` — machine-readable output for intake (no behavior change to existing callers).
- `scripts/backlog.js` — uses existing `take`, `owns`, `next` operations; no protocol change.
- `scripts/finalize.js` — unchanged landing path; deploy is observed after CI.
- Tests: `tests/orchestrator-cli.test.js`, `tests/orchestrator-lib.test.js`, `tests/orchestrator-worker.test.js`, `tests/orchestrator-store.test.js`, plus a focused intake/advance suite.
- Docs: `docs/unified-runtime-roadmap.md`, `docs/harness-lifecycle.md`, `README.md`, `CHANGELOG.md`.

## Data-model / API impact

- Journal schema is additive (`version: 2` written, `version: 1` still readable). No application database, Prisma schema, route, or public API change.
- New CLI commands and JSON payloads are additive; existing command behavior and exit codes are preserved.
- Board writes continue through `scripts/backlog.js`; no hand-edited board rows.

## Failure modes and human gates

- **Missing artifact** — `advance` refuses with `missing_artifact` and names the exact file and author persona. No job is created.
- **Provider funds/quota** — the run pauses, announces the failed provider/model and unfinished step, checkpoints, and waits for the operator. Never retries or degrades inline.
- **Red CI / failed landing** — job goes `failed` with `land_failed`; the row stays In progress; no deploy job is created.
- **Failed UAT deploy or data hygiene** — job goes `deploy_failed`, the scheduler pauses on `deploy`, and a follow-up row is opened. The row is not silently closed.
- **High-risk plan** — optional operator approval gate after `plan`; production deploy is always human-gated.
- **Crash/restart** — `run` re-reads the journal and artifacts and resumes at the first incomplete phase; completed phases are not re-executed.

## Non-goals

- No autonomous production deploy.
- No change to what "shipped" means for the existing manual path: `finalize` + CI green still lands a feature.
- No second scheduler, second invocation contract, or new queue.
