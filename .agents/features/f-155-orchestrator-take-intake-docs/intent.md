# F-155 — orchestrator take accepts its own intake docs

status: proposed

## Actor(s)

The library operator (and any agent acting for them) who hands a board row to the
autonomous factory from the console or the CLI.

## Need

"Take into factory" must reliably start a feature. Today every real take fails:
the command writes the feature's starter docs and handoff, then a clean-worktree
check counts those same files as pre-existing dirt. The row is also moved to
In progress before that check, so a refused take leaves a claimed row with no
factory job, and the console shows only a generic refusal.

## Outcome

One take action either starts the feature cleanly or leaves the board untouched
and names the real blocker. The feature's own intake docs never count as dirt;
unrelated local changes still block the take.

## Acceptance criteria

- A take on a worktree whose `.agents/` is tracked succeeds even though it writes
  `intent.md`, `plan.md`, `tests.md`, the QA-plan stub and the handoff.
- A take with an unrelated dirty file still fails with the exact path count.
- A refused take does not claim the board row; the retry after removing the dirt
  succeeds and journals the design job.
- The failure reason is written to stderr, so the console surfaces it instead of
  a generic message.
- `npm run test:orchestrator` is green.

## Boundaries

- In scope: the `take` intake validation, claim order, and error channel.
- Out of scope: scheduler admission, worker dispatch, and the feature docs'
  content.

## Open questions

- None.
