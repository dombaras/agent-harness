# F-181 — plan

status: planned

## Value-first sequence

1. Truthful oracle (serves operators and every queued row): bundle zod+picomatch, add shared artifact verifier and deterministic orchestrator verifier, and fix check-product placeholder detection so untouched scaffolds, blocked/null payloads and out-of-scope diffs never reach ready while valid artifacts with malformed JSON still do.
2. Prepared workspace and non-interactive hooks (serves operators and headless workers): add preflight with worktree/branch/lease/clean/sync/baseSha re-derivation and make global freshness hooks passive under AGENT_HARNESS_ORCHESTRATOR_WORKER=1.
3. Job contract in prompts and intake ordering (serves queued rows): validate/claim board rows before disk mutations, persist brief and structured owned files, carry brief/acceptance/owned/prior artifacts/ambiguity policy in prompts, parse zod-validated advisory finish payloads.
4. Structured owned files and right-sized design (serves small/bug rows): scope plan.md to an explicit Owned files section, add spec fast-path for T0/T1 and diagnose step for bug/incident/fix, fix deriveOwned root files and Read-only exclusion.
5. Bounded self-repair and outcome routing (serves unattended reliability): same-phase verifier repair (≤2), verify gate → builder repair with changed-diff invariant (≤2), policy violation revert/quarantine, needs_input taxonomy and orchestrator retry --answer/--reason.
6. Durable store and crash safety (serves overnight operation): zod state validation with corrupt backup, non-destructive five-file event rotation, separate attempt traces, birth-token worker lease with heartbeat and orphaned running/admitted reclamation, process-group kill and stall watchdog.
7. End-to-end factory loop (serves hands-off operation): auto-intake queued rows, real policy-gated auto-land for T0/T1 outside the hardcoded T3 floor, park T2/T3 for approval while siblings continue, no-progress exit 2, pre-land localized rebase-conflict repair, daemon mode with lease/quota-window resume.
8. Streaming adapter and eval matrix (serves maintainability): worker-adapter NDJSON session resume, deterministic fake-runtime eval suite covering all outcome classes and adversarial reward-hacking fixtures, docs update.

## Owned files

- `templates/scripts/**`
- `scripts/**`
- `contrib/**`
- `tools/build-vendor.mjs`
- `package.json`
- `package-lock.json`
- `tests/**`
- `docs/harness-lifecycle.md`

## Read-only files

- `BACKLOG.md`
- `CHANGELOG.md`

## Product concepts applied

- Trust from evidence, not claims: deterministic artifacts, diff scope, test-integrity and gates are the readiness oracle; agent prose/JSON is advisory.
- Reversibility and safety by default: low-risk T0/T1 work may land autonomously only outside the hardcoded T3/deny floor; high-risk work parks for a human; unauthorized edits are reverted and quarantined.
- Progress over ceremony: tier-sized design (single spec session for small non-bug work) and automatic diagnosis for bug kinds remove wasted cold sessions while keeping the gates.
- Fail visibly, never silently: every blocked outcome carries a named code and metadata; no-progress runs exit non-zero; corrupt state is backed up and reported.
- One contract, two surfaces: shared artifact verifier is consumed by both build-time gates and the runtime loop; template copies stay in lockstep via test:sources.
