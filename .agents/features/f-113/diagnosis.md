# F-113 — diagnosis

status: confirmed
symptom: nightly-static-unit-npm-not-found (exit 127)
confidence: high
owner: orchestrator
falsifier: self-review (read-only; bounded context — no separate persona run)

## Observed vs expected

- Observed: `.agents/qa-runs/nightly/latest.json` (stamp `2026-12-06T1545`)
  recorded `static-unit` fail, code 127, output `/bin/sh: 1: npm: not found`,
  after 13 s — before any test ran.
- Expected: the timer runs the same `npm run test:quick` gate as an interactive
  shell and reports a pass/fail verdict about the code.
- Reported by / evidence pointer: F-113 board row; F-114 heal row (same
  signature, duplicate producer); `.agents/qa-runs/nightly/latest.json`.

## Evidence

| # | Evidence | Source (file:line / command / log) | Supports |
|---|---|---|---|
| 1 | the gate command is a bare `npm run` shell spawn | `scripts/nightly.js:180`, `run()` at `:368` | lookup depends entirely on PATH |
| 2 | the unit runs node by absolute path, no Environment | `~/.config/systemd/user/agent-nightly-agent-harness.service` | systemd's default PATH is `/usr/bin:/bin:…` |
| 3 | npm exists only next to node | `command -v node npm` → `~/.local/bin/{node,npm}`; `/usr/bin/npm` absent | node resolved, npm did not |
| 4 | user-manager PATH lacks the node dir | `systemctl --user show-environment` | the service never sees the login PATH |
| 5 | the timer fired and the report is real | nightly `startedAt/finishedAt`, 13.5 s | not a missing run, not a model/gate failure |

## Candidate causes

| # | Cause | Likelihood | Discriminating test | Result |
|---|---|---|---|---|
| 1 | scheduler PATH lacks node's bin dir | high | run nightly with `PATH=/usr/bin:/bin` → 127; with `childEnv()` → pass | confirmed |
| 2 | npm not installed | low | `command -v npm` in a login shell → `~/.local/bin/npm` | refuted |
| 3 | nightly worktree lacked node_modules | medium | failure is 127 in 15 ms; no npm process started | refuted |
| 4 | broken worktree checkout | low | report names `@ fb56c64`; git reset succeeded | refuted |

## Ruled out

| Cause | Why ruled out | Evidence |
|---|---|---|
| missing npm | present in the login PATH | evidence #3 |
| failing test | `npm` never ran; no gate output | report output |
| stale/missing nightly | fresh report with timestamps | latest.json |
| flake | deterministic in the stripped-PATH fixture | new test |

## Falsification

- Reviewer: self-review (read-only; bounded context).
- Strongest alternative: the nightly worktree itself is broken, so the fix
  belongs in worktree setup.
- test that separates it: a deterministic nightly run in a temp project (no
  worktree) with a stripped PATH fails 127 pre-fix and passes with the change;
  the worktree is never involved.
- Outcome: alternative refuted; PATH resolution is the discriminator.
- Residual uncertainty: a non-systemd scheduler with no node on PATH cannot
  start the script at all; the cron fallback prints an absolute invoker and the
  unit generator is the supported path.

## Outcome oracle

- Before (red): `nightly.js run --root <tmp> --no-worktree` with
  `PATH=/usr/bin:/bin` → phase fail 127, `/bin/sh: 1: npm: not found`.
- After (green): same command → verdict pass; generated units contain
  `Environment=PATH=` with a dir where `command -v npm` succeeds.
- Command / observation: `node --test --test-name-pattern "F-113"
  tests/agent-harness.test.js` and `node --test tests/heal-deploy.test.js`.
- Environment / surface: hermetic temp dirs; deployed + template copies.
- Independent owner: orchestrator planned and executed the assertions.
