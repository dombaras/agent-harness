# QA plan — auto-resume / worktree session move (`backlog_worktree`)

## Change intent

Creating a feature worktree through the `backlog_worktree` tool used to leave the calling session pinned to the main checkout (OpenCode pins `context.worktree` to the launch tree), so later tool calls, checkpoints, and context-resume ran in the wrong tree — the publicvirtuallibrary auto-resume miss. The tool now moves the calling session into the new worktree (`ctx.session.move({ sessionID, directory })`, OpenCode 2.5.1 POST `/api/session/:id/move`), and always reports where the session stands: moved, skipped (`move: false` / no session id), or failed with the exact recovery call `tools.opencode.session.move (directory: "<dir>")`. The CLI prints a stable `worktree-dir: <absolute path>` line for both file and service backends, and the move/parse contract lives once in `tool-lib.js` so it is unit-testable without loading the TS plugin.

## Coverage map

- templates/.opencode/plugins/backlog.ts -> tests/agent-harness.test.js::"backlog_worktree auto-moves the calling session into the CLI-reported worktree" (delegation + `move` input + no private parser, static wiring) and the failure/skip blocks below (behavior via the shared helper the plugin calls) (behavior, T1)
- templates/scripts/backlog.js -> tests/agent-harness.test.js::"backlog worktree isolates a feature into a git worktree + branch and records it" (file backend emits `worktree-dir: <absolute path>`) + "backlog worktree prints worktree-dir on the service backend too (the tool move contract)" (service backend emits the same line) (behavior, T1)
- templates/scripts/qa/tool-lib.js -> tests/agent-harness.test.js::"backlog_worktree auto-moves the calling session into the CLI-reported worktree" + "backlog_worktree surfaces an actionable move command when the move fails or the API is missing" + "backlog_worktree never silently stays in main (move:false / no session id / CLI failure)" (behavior, T1)
- .opencode/plugins/backlog.ts -> byte-parity with templates/.opencode/plugins/backlog.ts (`diff -q`; the deployed twin executes the same code) (drift-guard, T1)
- scripts/backlog.js -> byte-parity with templates/scripts/backlog.js (`diff -q`; runtime covered by the CLI tests against the template copy) (drift-guard, T1)
- scripts/qa/tool-lib.js -> byte-parity with templates/scripts/qa/tool-lib.js (`diff -q`; runtime covered by the helper tests) (drift-guard, T1)
- tests/agent-harness.test.js -> the four new/updated blocks above execute under `node --test tests/agent-harness.test.js` and are wired into the existing `npm test` / `test:quick` suite (no new suite file) (behavior, T1)

## Test budget

- Four new blocks + one extended block in `tests/agent-harness.test.js`: pure Node (two are sub-millisecond helper calls; the service-backend block starts the existing mock HTTP service in its own process and creates one temp git worktree). Expected **< 1 s** for the focused run, no timers after teardown (`child.kill("SIGKILL")` in `finally`), temp dirs under `os.tmpdir()`.
- `npm run test:quick`: unchanged tier, no added server/emulator load.

## Oracle & owner

- `tool-lib.js` `parseWorktreeDir`/`worktreeMoveResult` -> **behavior**: a success calls `sessionMove` exactly once with `{ sessionID, directory: <abs> }`; a rejected/missing API returns the exact `tools.opencode.session.move (directory: "<dir>")` recovery command; `move: false`, an empty session id, and a CLI failure with no `worktree-dir:` line never call the API and never claim a move. Owner: the three `backlog_worktree …` blocks in `tests/agent-harness.test.js` — `new owner`.
- `backlog.js` worktree success path -> **behavior**: both backends print one `worktree-dir: <absolute path>` line matching the created directory. Owner: the extended `backlog worktree isolates …` block (file) + the service-backend block — extends the existing worktree owner.
- Plugin wiring -> **drift-guard**: the TS plugin delegates to `toolLib.worktreeMoveResult`, exposes `move`, and carries no private parser; deployed mirrors are byte-identical. Owner: `tests/agent-harness.test.js::"backlog_worktree auto-moves …"` + `diff -q`.

## Outcome oracle

- **Before (red)**: `backlog_worktree` returned only CLI stdout; the session stayed in main, so a fresh checkpoint in the worktree was never the session's checkpoint and context-resume skipped.
- **After (green)**: a successful tool call moves the session to the reported worktree and says so; every skip/failure path prints the exact `tools.opencode.session.move (directory: "<dir>")` command, so the agent can never silently continue in main.
- **Command / observation**: focused `node --test --test-name-pattern='backlog_worktree|backlog worktree isolates|backlog worktree prints worktree-dir' tests/agent-harness.test.js` → 5 pass; `npm run test:quick` green.

## Parallel-surface & variant audit

- `.agents/memory/flow-map.md` registers no flow whose surfaces intersect `.opencode/plugins/**`, `scripts/backlog.js`, or `scripts/qa/tool-lib.js` (tooling/harness paths) — no sibling or variant obligation.
- File backend `<->` service backend: both are exercised at runtime (one assertion each for the `worktree-dir:` contract).
- Template `<->` deployed mirror: byte parity via `diff -q` is the drift-guard; the test scaffolds execute the template copies.

## Test-design self-check

- [x] T1 exit/teardown — helper blocks are synchronous/promise-only; the service block runs the existing mock child and kills it in `finally`; no lingering timers.
- [x] T2 independent oracle — assertions check the API call payload, the exact recovery command, and that no call happens on skip paths; not a restatement of a constant.
- [x] T3 single owner — the helper contract is owned by the three `backlog_worktree …` blocks; the CLI line by the two worktree CLI blocks; deployed mirror parity is only a drift-guard.
- [x] T4 real surface — CLI blocks spawn the real `templates/scripts/backlog.js`; helper blocks require the real `tool-lib.js`; plugin wiring reads the real template.
- [x] T5 executed proof — one assertion per changed path executes in the focused run (plugin path via wiring + delegation assertion).
- [x] T6 cheapest tier — T1 Node-only, no emulator/network beyond the localhost mock already used by the service suite.
- [x] T7 wired — blocks live in `tests/agent-harness.test.js`, already in `npm test` / `test:quick`; no orphan file.
- [x] T8 hermetic — temp git repo + mock service only; board backend pinned to file by the suite bootstrap.
- [x] T9 fail-fast — the focused pattern returns in under a second; a red helper assertion fails on the first call payload.
- [x] T10 labels + negative case — behavior blocks plus three drift-guard parity entries; negatives cover rejected move, missing API, `move: false`, empty session id, and a CLI failure without `worktree-dir:`.

## Waivers

- None.
