# F-111 — diagnosis

status: confirmed
symptom: finalize-re-run-empty-commit
confidence: high
owner: orchestrator
falsifier: self-review (read-only; bounded context — no separate persona run)

## Observed vs expected

- Observed: CI run `47556058633` failed
  `tests/agent-harness.test.js:11218` ("finalize is idempotent — re-running
  never duplicates the row or re-archives"). Locally the second run printed the
  tail `?? .agents/handoffs/F-001.md`, ran `git add -u`, and `git commit` said
  "nothing to commit" before finalize exited 1.
- Expected: a second `finalize` whose tail is already committed skips the
  commit step and exits 0.
- Reported by / evidence pointer: F-111 board row; feedback `fb-ci-da147b7b`;
  local repro `node --test --test-name-pattern "finalize is idempotent"`.

## Evidence

| # | Evidence | Source (file:line / command / log) | Supports |
|---|---|---|---|
| 1 | the fixture commits `.agents/handoffs/F-001.md` before branching | `tests/agent-harness.test.js:11152-11156` | the handoff is tracked, not an untracked force-add case |
| 2 | the second run enters the commit branch although `git status` is clean | repro output: `??` line is the presence log, `git add -u` stages nothing | the condition, not staging, is wrong |
| 3 | `tailPresent` is filtered by existence only | `scripts/finalize.js:818` (pre-fix) | an unchanged tracked tail counts as pending |
| 4 | `forceAddTail` succeeds and is a no-op for a clean tracked file | `scripts/finalize.js::forceAddTail`; `git add -f` leaves no staged diff | the handoff's force-add hypothesis is wrong |
| 5 | red before, green after the filter change | `node --test --test-name-pattern "finalize"` -> 14/14 | confirmed cause + oracle |

## Candidate causes

| # | Cause | Likelihood | Discriminating test | Result |
|---|---|---|---|---|
| 1 | `forceAddTail` does not stage the fixture handoff (handoff hypothesis) | medium | inspect staged tree after `stageTail`; it is empty, so force-add ran on an unchanged tracked file | refuted |
| 2 | `tailPresent` treats any existing tail as commit-worthy | high | log the filtered list on the second run; the tracked handoff is included while `dirtyEntries()` is empty | confirmed |
| 3 | The fixture ignores `.agents/` and the handoff is untracked | low | `git ls-files .agents/handoffs/F-001.md` in the fixture lists it | refuted |
| 4 | The board archive writes twice and dirties the tree | low | second run logs "already archived — skipping the board write" and the archive count stays 1 | refuted |

## Ruled out

| Cause | Why ruled out | Evidence |
|---|---|---|
| force-add regression | the failing run's staged tree was empty; `git add -f` on an unchanged tracked file is a no-op | repro output |
| duplicate board row | second run reports "already archived"; the archive assertion passes | `tests/agent-harness.test.js:11223-11229` |
| test weakening / flake | the fixture is deterministic and the same test is red on the reported CI SHA | local repro |

## Falsification

- Reviewer: self-review (read-only; bounded context)
- Strongest alternative: `forceAddTail` stopped covering the fixture handoff
  after the F-110 landing, so the fix belongs in force-add.
- Test that separates it: after `stageTail` the index has no staged path, so
  there is nothing for force-add to cover; the handoff is already tracked. The
  empty index also proves the failure is the presence condition, not staging.
- Outcome: alternative refuted; the presence filter is the discriminator.
- Residual uncertainty: a tracked-but-modified tail relies on the normal dirty
  list (covered by `dirtyEntries()`), not on the new filter.

## Outcome oracle

- Before (red): second `finalize` -> `git commit` "nothing to commit" ->
  exit 1 (`1 !== 0`) at `tests/agent-harness.test.js:11222`.
- After (green): the same test exits 0; F-110's `tests/finalize-tail.test.js`
  stays 3/3 (untracked and ignored tails still commit).
- Command / observation: `node --test --test-name-pattern "finalize"
  tests/agent-harness.test.js` -> 14/14; `node tests/run.js
  tests/finalize-tail.test.js` -> 3/3.
- Environment / surface: hermetic temp-git fixtures; template + deployed
  `scripts/finalize.js`.
- Independent owner: qa-runner (execution); orchestrator planned the assertions.
