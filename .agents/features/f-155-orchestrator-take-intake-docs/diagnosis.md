# F-155 — diagnosis

status: confirmed
symptom: `orchestrator take --feature F-397` exits 2 with `working tree is not clean (3 path(s))` immediately after scaffolding the feature docs.
confidence: high
owner: orchestrator CLI
falsifier: a take on a clean worktree with a tracked `.agents/` tree that still fails on paths other than the intake docs.

## Observed vs expected

- Observed: taking LibraryOS F-397 created the worktree and its three intake
  files, then failed the clean-worktree check on those same files. The board row
  had already moved to In progress and no design job was journaled. The console
  showed only "The orchestrator refused the action."
- Expected: take either journals the design job and claims the row, or refuses
  before mutating anything and names the blocker.
- Reported by / evidence pointer: LibraryOS F-397 reproduction; checkpoint
  `.agents/handoffs/f-397-take-intake-fix.md`.

## Evidence

| # | Evidence | Source (file:line / command / log) | Supports |
|---|---|---|---|
| 1 | Take scaffolds docs, writes the handoff, then validates the same worktree | `templates/scripts/orchestrator.js` `cmdTake` (scaffold → writeHandoff → validateEnqueue) | candidate 1 |
| 2 | Validation counts every porcelain path, including the intake docs | `validateEnqueue` dirty check | candidate 1 |
| 3 | The board is claimed before validation | `cmdTake` (claimRow before validateEnqueue) | candidate 2 |
| 4 | The console reads the last stderr line for a 422 | `services/board/src/app/api/console/agent-loop/actions/route.ts` | candidate 3 |
| 5 | The existing test fixture gitignores `.agents/`, hiding the dirt | `tests/orchestrator-lifecycle.test.js` `repo()` | why CI missed it |
| 6 | A fixed CLI took F-397: design job queued, factory view shows it admissible | `orchestrator take` / `view --json` | fix works |

## Candidate causes

| # | Cause | Likelihood | Discriminating test | Result |
|---|---|---|---|---|
| 1 | The clean-tree check counts the intake docs take just wrote | high | Run take on a tracked `.agents/` tree with no other changes; inspect the dirty paths | confirmed: the three intake paths were the only dirt |
| 2 | The board is claimed before the precondition can refuse | high | Refuse a take with one unrelated dirty file; check whether the row moved | supported: claim ran before validation |
| 3 | The console cannot display the refusal reason | medium | Trace the 422 detail source; compare with the CLI's stdout/stderr channels | supported: validation printed JSON to stdout only |

## Ruled out

| Cause | Why ruled out | Evidence |
|---|---|---|
| Worktree creation failed | The worktree existed and contained the scaffold docs | reproduction output |
| The board row was ineligible | The row was queued and `plan --json` listed it; a dry run passed | `take --dry-run` exit 0 |
| A user file was actually dirty | `git status` showed only the three files take had just written | worktree status after the failure |

## Falsification

- Reviewer: main orchestrator (red→green reproduction)
- Strongest alternative: the scaffold writes into the main checkout, so the
  worktree check sees a genuinely dirty source. Ruled out: the three paths were
  inside the worktree and created by the take itself.
- Test that separates it: `tests/orchestrator-lifecycle.test.js` "take ignores
  its own intake docs..." — tracked `.agents/`, no unrelated dirt; must pass.
- Outcome: pass with the fix, fail with the old check.
- Residual uncertainty: a custom `--slug` that differs from a prior attempt can
  leave an older doc tree dirty; that remains a real refusal, which is correct.

## Outcome oracle

- Before (red): `take` exits 2, `taken: false`, `working tree is not clean (3 path(s))`.
- After (green): `take` exits 0, `taken: true`, job `F-397:design` queued.
- Command / observation: `node templates/scripts/orchestrator.js take --feature F-397 --json`
  against LibraryOS; `view --json` shows F-397 in the design station.
- Environment / surface: LibraryOS checkout, tracked `.agents/`, worktree
  `/home/ronen/develop/.worktrees/publicvirtuallibrary/f-397`.
- Independent owner: `npm run test:orchestrator` (exit code, not the CLI's prose).

## Open questions

- None.
