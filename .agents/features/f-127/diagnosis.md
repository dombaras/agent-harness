# F-127 — diagnosis

status: confirmed
symptom: board-clear-drops-local-rows
confidence: high
owner: main orchestrator
falsifier: main orchestrator (behavioral interruption repro + code tracing)

## Observed vs expected

- Observed: `convergeCanonical` durably clears the working copy of `BACKLOG.md` with `git checkout -- BACKLOG.md` (diverged-rebase path `scripts/qa/board-sync.js:338`, fast-forward path `:373`) after capturing the uncommitted board rows only in memory (`saved` + `rec.board`). A process interruption between the clear and the later `fs.writeFileSync` leaves the checkout on the committed board; the next sync has no record of the uncommitted rows, so they are gone (repro: exit 1, row F-900 absent).
- Expected: an interrupted or failed convergence never drops uncommitted local board rows. The destructive clear must be conditional (only when the working board actually differs from HEAD), backed by a durable on-disk copy, and recovered by the next sync even after a hard process death.
- Evidence pointer: `/tmp/opencode/repro-f127.js` (red run) and `scripts/qa/board-sync.js:338`, `:373`, with the only durable copy taken at `:344` / `:376` after the clear.

## Evidence

| # | Evidence | Source (file:line / command / log) | Supports |
|---|---|---|---|
| 1 | The working board is cleared unconditionally before the ff/rebase | `scripts/qa/board-sync.js:373` (`git checkout -- BACKLOG.md`), `:338` (same in the diverged-rebase path) | candidate 1 |
| 2 | Local rows live only in memory across the clear | `scripts/qa/board-sync.js:337` / `:371` (`saved = readWorkingBoard(root)`), then the checkout; the reconciled `rec.board` is written only later (`:347`, `:389`) | candidate 1 |
| 3 | A process interruption after the clear loses the row | `/tmp/opencode/repro-f127.js` — interrupted run leaves `row on disk after crash: false`; second converge forwards but does not restore it (`local row survived: false`, exit 1) | candidate 1 |
| 4 | The failed-fast-forward restore path restores `saved` before returning | `scripts/qa/board-sync.js:375-387` (`ff.status !== 0` → `writeFileSync(saved)`), plus the new F-127 behavior test | candidate 2 (refuted) |
| 5 | `replayBoardOnly` has the same window via `git reset --hard` | `scripts/qa/board-sync.js:258-260` — reset advances the tree, then `rec.board` is written; a crash between them drops the working rows | candidate 3 |
| 6 | The checkout is only needed when the working board differs from HEAD | `convergeCanonical` writes `rec.board` in every success path; a clean board needs no checkout at all | candidate 1 (fix direction) |

## Candidate causes

| # | Cause | Likelihood | Discriminating test | Result |
|---|---|---|---|---|
| 1 | The destructive `git checkout -- BACKLOG.md` (and the `git reset --hard` in `replayBoardOnly`) discards uncommitted rows whose only other copy is in the process; an interruption or crash before the board rewrite has nothing to recover from. | high | run converge against a temp origin/target with an uncommitted local row and interrupt it after the clear (patched `spawnSync` throws on `--ff-only`), then run converge again and assert the row is still present; pre-change exit 1, post-change exit 0 | confirmed |
| 2 | The failed-fast-forward path loses the rows because it only restores `saved` in memory and then overwrites it. | medium | force `git merge --ff-only` to fail with genuine non-board dirt and assert the local row is on disk after `ok:false`; the restore at `:376` already covers it | refuted |
| 3 | The ahead-only replay's `git reset --hard upstream` is the same defect class and would drop rows on interruption. | medium | interrupt `replayBoardOnly` between its reset and its write; the pre-change code leaves only upstream's board | same defect (verified by inspection) |
| 4 | `publishBoard` rewrites the board and discards local rows. | low | trace `publishBoard`: it stages/commits the file, never checks it out or resets the worktree | refuted |

## Ruled out

| Cause | Why ruled out | Evidence |
|---|---|---|
| Failed fast-forward restore path drops rows | the failure branch writes `saved` back before returning `ok:false`; behavior test F-127 covers it | `scripts/qa/board-sync.js:375-387` |
| `publishBoard` discards local rows | it only `git add -f` / `commit` / `push` the file; no checkout or reset | `scripts/qa/board-sync.js:413-464` |
| The row was archived upstream | the repro's F-900 exists only in the target working tree, never in origin or HEAD | `/tmp/opencode/repro-f127.js` setup |

## Falsification

- Reviewer: main orchestrator (behavioral interruption repro + code tracing; the falsifier persona was not dispatched for this P2 script-local fix).
- Strongest alternative: the row is not actually lost — git or a later reconcile recovers it from a stash/object.
- Test that separates it: the repro's interrupted child process exits before any stash/commit; `git checkout -- BACKLOG.md` creates no object. The second converge reports only `fast-forwarded main` and the row is absent, so nothing recovered it.
- Outcome: the alternative is false; the loss is real and only a durable pre-clear copy plus a recovery step prevents it.
- Residual uncertainty: an OS-level power loss between the atomic backup rename and the clear could still lose the board write; that is the same exposure as any write and is narrowed, not eliminated, by writing the backup atomically.

## Outcome oracle

- Before (red): `/tmp/opencode/repro-f127.js` exits 1; after the interrupted converge the local row is absent and the second converge reports only `fast-forwarded main`.
- After (green): the same repro exits 0; the second converge notes the recovered rows and `BACKLOG.md` contains the local row; the upstream-archived row is still dropped.
- Command / observation: `node /tmp/opencode/repro-f127.js` (red→green) and `node --test --test-name-pattern='F-127' tests/agent-harness.test.js`.
- Environment / surface: local temp bare-origin/clone git trees; no network, server, DB, or device.
- Independent owner: the behavior test drives the real `board-sync.js` module and real git, not a mock of the clear.

## Open questions

- none
