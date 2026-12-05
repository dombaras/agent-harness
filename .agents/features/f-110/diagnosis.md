# F-110 — diagnosis

status: confirmed
symptom: finalize-drops-the-feature-tail-docs
confidence: high
owner: orchestrator
falsifier: self-review (read-only; no separate persona run in this bounded context)

## Observed vs expected

- Observed: the first F-110 landing `0617417` carried the code, tests, and
  changelog but not its own new `.agents/features/f-110/*`,
  `.agents/qa-plans/F-110.md` or `.agents/handoffs/F-110.md`. The worktree was
  pruned with them still untracked. F-109 showed the same loss in `320cb98` and
  needed the docs restored by `f3fd6da`.
- Expected: `finalize` commits the whole feature tail before `ship`, so the
  post-land prune cannot destroy the design record.
- Reported by / evidence pointer: F-110 board row; `git show --stat 0617417`;
  `git check-ignore -v .agents/features/f-110/meta.json`.

## Evidence

| # | Evidence | Source (file:line / command / log) | Supports |
|---|---|---|---|
| 1 | the first F-110 landing omitted its own docs | `git show --stat 0617417` | the symptom is real |
| 2 | the root `.agents/` tree is ignored in this dogfood checkout | `git check-ignore -v .agents/features/f-110/meta.json` -> `.gitignore:11:/.agents/` | the docs are invisible to git |
| 3 | `stageTail` scans `git ls-files --others --exclude-standard` | `templates/scripts/finalize.js::untrackedFiles` | ignored files never reach the sweep |
| 4 | finalize's dirty list was empty for the docs while their files existed | the `0617417` finalize log listed only tracked changes + the test | not a write-ordering problem |
| 5 | the ignore fixture is red without force-add and green with it | `tests/finalize-tail.test.js` (3 tests) | confirmed cause + oracle |

## Candidate causes

| # | Cause | Likelihood | Discriminating test | Result |
|---|---|---|---|---|
| 1 | docs written in the shared main checkout while finalize ran in a worktree | low for this landing | the docs were written into the landing worktree; `syncTail` logs no move | refuted for F-110 |
| 2 | root `/.agents/` ignore hides brand-new docs from status/ls-files | high | `git check-ignore -v` + `git status` show nothing; force-add stages them | confirmed |
| 3 | `stageTail` blocks `.agents` paths | low | read `isBlockedPath`/`BLOCKED_PATTERNS`; `.agents` is not blocked | refuted |
| 4 | docs created after the finalize commit | low | the files existed before `finalize` ran; the log shows no tail entry | refuted |

## Ruled out

| Cause | Why ruled out | Evidence |
|---|---|---|
| `stageTail` blocks `.agents` docs | `BLOCKED_PATTERNS` covers generated/symlink/machine-local paths only | `templates/scripts/finalize.js` |
| A late write after the commit | the docs were written before `finalize`; its dirty list did not show them | `0617417` finalize output |
| The prune removed a dirty worktree | `worktree-prune` refuses a worktree with `git status --porcelain` output | `templates/scripts/backlog.js:1637-1641` |

## Falsification

- Reviewer: self-review (read-only; bounded context — no separate falsifier dispatch)
- Strongest alternative: the docs were in another checkout and `syncTail` should
  have moved them; the fix would be the shared-checkout migration alone.
- Test that separates it: the first F-110 landing already had `syncTail`, and its
  finalize log printed no `moved ...` line; the files were in the landing
  worktree, so `syncTail` skipped them by design. `git check-ignore` then proves
  the ignore rule is the discriminator.
- Outcome: the alternative is refuted for this landing; the shared-checkout path
  remains fixed and covered by the first two tests.
- Residual uncertainty: a tracked doc edited in another checkout is copied, not
  moved (matches the old handoff behavior).

## Outcome oracle

- Before (red): with `.gitignore` `/.agents/`, a new feature plan is invisible to
  `git status`; `forceAddTail` does not exist, so staging stays empty.
- After (green): `forceAddTail` stages `.agents/features/F-110/plan.md` with
  `git add -f`; `syncTail` treats an ignored source as untracked and moves it.
- Command / observation: `node tests/run.js tests/finalize-tail.test.js` -> 3/3
  pass; environment: hermetic temp bare-origin fixture; independent owner: QA
  runner.
