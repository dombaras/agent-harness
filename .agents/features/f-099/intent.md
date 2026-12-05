# F-099 — intent

## Actor

The solo operator running the harness across both OpenCode and agy, who wants
overnight repair and parallel feature work to keep moving without babysitting
two separate control planes.

## Need

Today, repair dispatch is runtime-pluggable, but parallel delivery and
nightly scheduling do not yet span both CLIs. The operator needs workers from
either CLI to share the same capacity limits and needs either existing nightly
entry point to start the same bounded repair loop. Otherwise unattended work
either stalls on the “other” CLI or risks duplicate work and machine overload.

## Outcome

The operator can leave the harness to detect and attempt bounded repairs
overnight through either CLI, and can run parallel delivery across both without
capacity collisions or a second scheduler to maintain. Repairs still stop for
human approval; the operator gets a full audit trail and can trust the
red-to-green evidence before deciding what lands.

## Acceptance criteria

1. Parallel delivery supports OpenCode and agy workers through one shared
   capacity envelope. Concurrent work respects disjoint write scopes and
   available capacity; excess work is throttled or refused rather than
   oversubscribing the machine or colliding on writes.
2. The same bounded nightly repair flow can be triggered by the systemd nightly
   timer or agy schedule. Both entry points respect the existing non-overlap
   protection and capacity limits, so the operator does not maintain a second
   repair queue or scheduler.
3. On **each** CLI (agy and OpenCode), a live end-to-end drill injects a real
   failing test; `heal watch` deduplicates and routes it; the repair prepares
   an isolated `heal/<id>` worktree and executes a bounded T1 repair; red-to-
   green verification plus `test:wiring` and `test:qa-plan` pass; execution
   then stops at the human approval gate with the full audit trail. This is
   the Phase 5b Done criterion and preserves the 5a approval boundary.

## Non-goals

- Autonomous merge, landing, or bypassing human approval.
- Repairs beyond bounded T1, or changing the shipped `heal run` runtime and
  failover contract.
- A new scheduler, separate repair queue, or higher machine-capacity limits.
- Replacing OpenCode parallel delivery or changing its existing behavior.

## Evidence

- `docs/unified-runtime-roadmap.md` — Phase 5a/5b scope, dependencies, and Done.
- `CHANGELOG.md` — 0.8.8 shipped 5a contract and 0.9.0 reservation.
- `docs/self-healing.md` — “What exists now” and “What comes next”.
- `BACKLOG.md` — F-099 row.
- `scripts/qa/orchestrator-lib.js` and `scripts/orchestrator.js` — existing
  capacity-aware parallel delivery behavior.
- `templates/.agents/workflows/feature_pipeline.py` and
  `templates/.agents/plugins/agent-harness/rules/AGENTS.md` — agy DAG,
  capacity, write-scope, and worker contract.
