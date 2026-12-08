# F-128 — diagnosis

status: confirmed
symptom: update-blocked-by-redundant-board-dirt
confidence: high
owner: main orchestrator
falsifier: falsifier (subagent ses_da87359f6ffecikM9I4LGTZKSO)

## Observed vs expected

- Observed: `agent-harness update` on a clean stale checkout (1 behind
  `origin/main`) whose tracked `BACKLOG.md` is dirty but byte-identical to
  upstream refuses to fast-forward: `target is 1 behind origin/main but could
  not fast-forward (uncommitted changes overlap) — reconcile first: git pull
  --rebase`. The same worktree state fast-forwards with the raw sequence
  `git fetch && git checkout origin/main -- BACKLOG.md && git merge --ff-only
  origin/main`.
- Expected: redundant dirt that carries no local information (working bytes
  already equal to upstream) is cleared so the update can fast-forward; only a
  genuine local board edit blocks convergence. This closes the dirty half of
  the LibraryOS stale-checkout postmortem's W4 finding.
- Reported by / evidence pointer: F-128 board row (`BACKLOG.md`); W4 in
  `/home/ronen/develop/publicvirtuallibrary/.agents/reviews/stale-checkout-2026-12/REPORT.md:71`.

## Evidence

| # | Evidence | Source (file:line / command / log) | Supports |
|---|---|---|---|
| 1 | `clearRedundantDirty()` skipped `BACKLOG.md` unconditionally before the byte-identical check | `bin/agent-harness.js:1084` (pre-fix) | candidate 1 |
| 2 | `runGit()` trims stdout, so the first porcelain line loses its leading status space; `line.slice(3)` then corrupts the only/first path | `bin/agent-harness.js:910`, debug run below | candidate 1 |
| 3 | Debug run: `line="M BACKLOG.md" p="ACKLOG.md"` — the first dirty file is addressed by a nonexistent path and is never cleared | `HARNESS_DEBUG_CLEAR=1 HARNESS_BIN=$PWD/bin/agent-harness.js node /tmp/opencode/w4-probe.js` | candidate 1 |
| 4 | Probe A: target 1 behind, tracked `BACKLOG.md` dirty and `git diff --name-only origin/main -- BACKLOG.md` empty → `h.deploy()` throws "could not fast-forward (uncommitted changes overlap)"; HEAD stays behind | same probe | candidate 1 |
| 5 | Probe B: identical fixture, raw `git checkout origin/main -- BACKLOG.md && git merge --ff-only origin/main` → HEAD == origin/main, clean tree | same probe | candidate 2 refuted |
| 6 | `upstreamState()` fetches and the error names the correct `1 behind` count | `bin/agent-harness.js:1016-1030`, probe output | candidate 3 refuted |

## Candidate causes

| # | Cause | Likelihood | Discriminating test | Result |
|---|---|---|---|---|
| 1 | `clearRedundantDirty()` cannot clear a redundant dirty `BACKLOG.md`: the unconditional board skip ignores byte-identical content, and the first porcelain line's path is corrupted by a stdout trim, so the first dirty file of any status is misaddressed | high | Put a tracked, byte-identical dirty `BACKLOG.md` on a 1-behind checkout; run `h.deploy()` and the raw clear+merge on the same fixture | confirmed |
| 2 | Fixture artifact: the bare-origin/fetch setup is not the shape of a real project checkout | medium | Repeat the raw git sequence in the same fixture: if it fast-forwards, the fixture is capable and the wrapper refused | refuted |
| 3 | Wrapper bug in upstream detection or the merge step (no fetch, wrong upstream, wrong ahead/behind), independent of the dirty-file clearing | medium | Check the error's count and fetch state; clear the board file and re-run the same merge | refuted |
| 4 | Genuine local board edit: the dirty `BACKLOG.md` carries a row upstream does not have | low | `git diff --quiet <upstream> -- BACKLOG.md` (0 = identical) | refuted |

## Ruled out

| Cause | Why ruled out | Evidence |
|---|---|---|
| Fixture artifact | The raw git sequence fast-forwards the same fixture to `origin/main`; the fixture's remote and fetch state are sound | evidence 5 |
| Upstream-detection / merge-step bug | The wrapper fetches and reports the correct `1 behind`; the same merge succeeds once the board file is cleared | evidence 6, probe B |
| Genuine local board edit | After `git fetch`, `git diff --name-only origin/main -- BACKLOG.md` is empty; the bytes are identical to upstream | evidence 4 |

## Falsification

- Reviewer: falsifier (subagent)
- Strongest alternative: The F-128 diagnosis misattributes W4's root cause. The LibraryOS failure was a **committed** (ahead) board row (`87a9489`), not a dirty-but-identical file; `syncTargetBranch` returns "blocked" on `st.ahead > 0` at `bin/agent-harness.js:1044` **before** `clearRedundantDirty` runs at `:1058`, so the `p === "BACKLOG.md"` skip at `:1084` was unreachable in the real incident and could not have caused it.
- Test that separates it: Reconstruct the incident — checkout behind **and** ahead via a committed `BACKLOG.md` row — then `h.deploy()`; the divergence message fires, unchanged by the fix. Cheaper proof (already observed by reading): `clearRedundantDirty` only scans `git status --porcelain --untracked-files=no` (`:1079`), so a committed board row is invisible to it; the skip's removal can never clear or repair an ahead commit.
- Outcome: weakened — the dirty-case mechanism is sound (the skip does block a byte-identical dirty `BACKLOG.md`, and the diff check would clear it losslessly), but the diagnosis's claim that dropping the skip is "the documented W4 corrective action" is refuted: W4's remediation says to *keep* the exemption for the board-sync writer and *add a divergence repair path* (re-register the row + drop/rebase the commit) — neither of which the proposed fix does.
- Residual uncertainty: whether the committed/diverged board-row repair path is scoped to a separate feature; the "green" oracle only exercises the synthetic dirty case, so confidence that this fixes the documented W4 failure is **low**, while confidence in the narrow dirty-case mechanism is high.

## Outcome oracle

- Before (red): the new regression test
  `update fast-forwards past a redundant dirty BACKLOG.md (W4)` fails on HEAD:
  the deploy path throws "could not fast-forward (uncommitted changes overlap)".
- After (green): the same test passes: `syncResult.synced` is true, HEAD equals
  `origin/main`, the tree is clean, and the board bytes equal upstream.
- Command / observation: `node --test --test-name-pattern='redundant dirty BACKLOG' tests/agent-harness.test.js`
- Environment / surface: local bare-origin fixture through the real
  `h.deploy()` update path (`bin/agent-harness.js`); no server or DB.
- Independent owner: qa-architect (assertion reviewed against the W4 postmortem).

## Open questions

- The falsifier is right that the incident's committed (ahead) board row is
  still refused by the divergence gate before `clearRedundantDirty` runs; the
  postmortem's "divergence-specific repair path that re-registers the row and
  drops/rebases the commit" is a separate feature, not this guard. This
  diagnosis covers the dirty half, whose red oracle is reproduced above.
- Do we want that repair path next, or is the divergence refusal + operator
  reconcile sufficient until a board tombstone exists?
