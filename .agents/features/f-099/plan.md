# F-099 — plan

Value: the operator can leave parallel delivery and bounded nightly repair running
across **both** CLIs without a second queue, a second scheduler, or a capacity
collision — and every repair still stops at the human approval gate.

## Value-first sequence

1. **One runtime contract** (done): the 5a invocation shape is shared, so
   OpenCode and `agy` workers cannot drift. (`templates/scripts/qa/runtime-invocation-lib.js` + deployed copy + tests.)
2. **One capacity envelope for workers**: an admitted orchestrator job can be
   executed by either runtime; admission/conflict/capacity rules stay authoritative.
3. **One schedule, two runtimes**: the existing systemd timers remain the only
   scheduler; they may dispatch `opencode` or `agy`. Native `agy schedule` is not
   available in `agy 1.5.19` and is recorded as an upstream gap, never faked.
4. **Proof before closure**: a live red→green drill on each CLI, with the
   approval stop and full audit trail.

## Product concepts applied

- **Trust before autonomy**: the worker stops at `ready`; only the single lander
  calls `finalize`, and the live drill still stops at human approval.
- **One control plane**: the operator keeps one board, one journal, one capacity
  envelope and one scheduler while gaining a second runtime.
- **Honest capability**: the missing native `agy schedule` is recorded as an
  upstream gap instead of a fake shim.
- **Bounded blast radius**: capacity is sampled immediately before spawn, a
  `!ok` verdict refuses, and `auto` fails over only on a quota/funds stop.

## Decisions

- **Runtime invocation reuse.** `runtime-invocation-lib.js` owns
  `resolveRepairRuntime`, `buildRepairInvocation`, `classifyRepairResult`, and
  `parseRepairAgentResult`; `heal-act.js` re-exports them unchanged. New worker
  code imports the same module — no second invocation shape.
- **Worker dispatch is explicit and default-OFF.** New CLI
  `node scripts/orchestrator.js work --feature <id> [--runtime opencode|agy|auto]`
  is refused unless the existing orchestrator flag is enabled
  (`AGENT_HARNESS_ORCHESTRATOR=1` or `.agents/orchestrator.json {enabled:true}`).
  OpenCode behavior, plugins, and prompt-prefix files stay untouched.
- **`agy /swarm` + `run_workflow` mapping.** Interactive `/swarm` is an `agy`
  built-in; its headless equivalent for one bounded job is
  `agy -p --output-format json` (same prompt/finish contract). Multi-persona
  fan-out keeps using the shipped `.agents/workflows/feature_pipeline.py`
  (capacity-capped, disjointness-checked, write-ACL enforced). The worker
  records which surface it used (`runtime`, `surface: headless|run_workflow`).
- **Dual scheduler, honestly.** `agy 1.5.19` rejects `agy schedule` (probe:
  `unexpected argument "schedule"`). The systemd `agent-heal-<slug>.timer`
  remains the scheduler and passes the runtime (`--agent opencode|agy|auto`) to
  the same `heal run`; the native-`agy` scheduling gap is filed as a board row
  with the probe evidence. No fake `schedule` shim.
- **One heavy tier.** Every worker launch goes through `capacity-lib.evaluate`
  with the pending heavy class; a `!ok` verdict refuses before spawn.

## Steps

1. **Worker runtime module (pure + CLI).** Add
   `templates/scripts/qa/orchestrator-worker.js` (+ deployed copy):
   - `workerPlan(job, ctx)` → `{ok, code, reason, invocation, worktree, prompt}`,
     pure (injected capacity/now/lease), reusing `runtime-invocation-lib` and
     `orchestrator-lib` admission;
   - `workerPrompt(job)` → bounded reproduce-first prompt with feature docs,
     owned globs, and the finish schema;
   - `runWorker(root, job, opts)` → spawn one runtime, classify, and return the
     attempt record. No shell strings; argv arrays only.
   Verify: unit tests + `node --check`.
2. **Wire the CLI.** `scripts/orchestrator.js` gains `work`:
   - resolve the job, refuse when the flag is off or the job isn't `admitted`;
   - materialize/validate the worktree (job.worktree or `backlog worktree`),
   - capacity/lease check, spawn, record `worker`/`runtime`/`surface` + attempt
     in the job history and `.agents/orchestrator/events.jsonl`;
   - `admitted → running → ready` on exit 0, `failed`/`retry_wait` otherwise;
   - quota-only failover when `--runtime auto` (reuse `classifyRepairResult`).
   Verify: `tests/orchestrator-cli.test.js` additions with a fake runtime binary.
3. **Scheduler wiring.** `scripts/qa/heal-init.js` timer units pass
   `--agent ${policy.repair.agent || "auto"}` (or an explicit
   `--agent` at init); `heal init` remains idempotent; document both runtime
   choices. File the native-`agy schedule` gap as a board row.
   Verify: `tests/heal-deploy.test.js` unit text assertions + idempotent re-init.
4. **Docs + changelog.** `docs/unified-runtime-roadmap.md` Phase 5b marked shipped
   with the scheduler decision; `docs/self-healing.md` notes `--agent` on timers;
   `CHANGELOG.md` 0.9.0 entry. (docs persona.)
5. **Gates + finalize.** `npm run lint && npm run test:quick && npm run
   test:orchestrator && npm run test:agy`, then the per-change gates
   (`test:qa-plan`, `test:wiring`, `test:docs`, `test:product`), then
   `npm run finalize -- --feature F-099` once.

## Live dual-CLI drill

One heavy tier at a time; use an isolated `heal/<id>` worktree from `heal run`.

For **each** runtime (`opencode`, then `agy`):

1. Inject a real failing test in the isolated worktree (or let `heal` route an
   existing red gate signature) and run `node scripts/heal.js watch --once` →
   assert one deduped item with a stable `[heal:...]` marker.
2. `node scripts/heal.js run --agent <runtime>` (explicit consent) → assert the
   item is `attempting`, a bounded T1 repair runs, and the playbook command is
   re-run in the worktree.
3. Assert red→green: playbook command exit 0; `npm run test:wiring` and
   `npm run test:qa-plan` pass on the repaired tree.
4. Assert the item stops at `verified`/approval — no auto-merge, no land — and
   the audit records `runtime`, argv label, worktree, and verification.
5. Evidence under `.agents/qa-runs/F-099/<runtime>-drill.json` + handoff note.

The drill is the 5b oracle; unit tests alone do not close the phase (F-081).

## Risks & rollbacks

- A worker could double-run a job: the transition `admitted → running` is
  single-flight (store transition returns `illegal_transition` on a second
  claim); the land lock is unchanged.
- Capacity race: sample immediately before spawn; a `!ok` refusal is a clean
  `blocked` result, never a partial spawn.
- `agy` headless prompt may ignore `/swarm`; we do not depend on it — the
  headless contract is `-p`, and multi-persona fan-out stays in `run_workflow`.
- Rollback: `enabled:false` restores the inert scheduler; the extraction keeps
  `heal-act` exports byte-compatible.

## Test handoff (qa-architect)

- Pure: runtime resolution/invocation/classification (done), `workerPlan`
  admission/capacity/flag/conflict cases, prompt bounds, quota-only failover.
- CLI: `work` refuses flag-off/wrong-state/capacity, claims single-flight,
  transitions on success/failure, records runtime/surface, fake binary argv.
- Store/init: timer unit includes `--agent`, idempotent re-init, `heal sources`
  unaffected.
- Wiring: new suite in `test:quick` + `test`; deployed/template byte parity.
- Live: both CLI drills above, evidence files, no auto-land.

## Out of scope

- Native `agy schedule` emulation, a second scheduler/queue, auto-merge/land,
  T2/T3 repair, OpenCode plugin/prefix changes, schema/tenancy changes.
