# F-084 — Antigravity CLI (`agy`) Full Behavioral Parity with OpenCode (v0.7.1)

status: in-progress

## Actor(s)

- A developer using `agy` side-by-side with `opencode` across harness-managed repos (e.g. `agent-harness` and LibraryOS): expects harness auto-updates (commit + push on `main`, safe worktree fast-forward), the persistent harness version badge, and every safety/hygiene/checkpoint guardrail to work identically in `agy` without manual steps.
- An OpenCode-only developer or CI environment: must see zero regressions and zero side effects.

## Need

`v0.7.0` shipped basic `agy` coexistence, but a direct audit against `contrib/global-plugins/harness-freshness.ts`, `templates/.opencode/plugins/harness-version/`, `templates/.opencode/plugins/context-guard.ts`, and `agent-harness run` revealed 9 behavioral parity gaps:
1. No machine-global auto-freshness plugin for `agy` (OpenCode's `harness-freshness.ts` automatically runs `agent-harness update --target <tree>` commit+push on `main` and fast-forwards clean worktrees across every repo).
2. No persistent harness version badge in `agy`'s footer (`statusLine` with `stack_with_default: true`).
3. Missing branch-switch guard (`git checkout`/`git switch` while another live session shares the checkout).
4. Missing machine capacity guard (WSL2 heavy-tier/RAM protection via `capacity-lib.js`).
5. Missing oversized `.agents/**` state-doc pre-read guard (`F-059`).
6. Missing deterministic fallback checkpoint on `Stop` (`checkpoint-fallback.js` `F-067`) + heartbeat.
7. Missing `SessionStart` housekeeping (`pruneLeases`, detached `backlog sync`, detached `harness-update.js refresh --force`).
8. Missing shell hygiene blocks (`repeatInspectBlock` + `pollCommand`, respecting `AGENT_GUARD_TOOLBLOCK=0`) and structured `.agents/guard-events.jsonl` logging.
9. `agent-harness run` only supports `opencode run`, not `--agent agy [--model <id|alias>]`.

## Outcome

`v0.7.1` closes all 9 gaps so `agy` and `opencode` behave identically across every harness-managed repo:
- `agent-harness install-global` symlinks `contrib/agy-global/agent-harness-freshness/` into `~/.gemini/config/plugins/agent-harness-freshness` and wires `contrib/agy-global/statusline.js` into `~/.gemini/antigravity-cli/settings.json` `statusLine` (`stack_with_default: true`, only when unset unless `--force`).
- `freshness.js` automatically runs `agent-harness update --target <tree>` (deploy + commit + push) on stale `main`, fast-forwards clean worktrees, writes `.serve/harness-{update,freshness}.json`, and injects restart/blocked notices (`systemMessage` + `metadata.user_markdown`).
- `statusline.js` renders the exact `harness v0.7.1` / `↑<latest>` / `↻restart` / `⚠update blocked` badge in `agy`'s persistent bottom footer, and renders nothing in non-harness repos.
- `agy-guard.js` enforces branch-switch, capacity, oversized state-doc pre-read, shell hygiene blocks, `guard-events.jsonl` logging, `SessionStart` housekeeping, and `Stop` fallback checkpoints.
- `agent-harness run --agent agy [--model <id|alias>]` executes autonomous multi-phase loops on `agy -p`.

## Acceptance criteria

- Global `agy` freshness plugin auto-updates a stale `main` checkout via `agent-harness update --target <tree>`, fast-forwards a clean linked worktree, fails closed with a `blocked` verdict/notice when diverged or overlapping dirty files exist, throttles `PreInvocation` checks by 15 minutes, and writes `.serve/harness-{update,freshness}.json`.
- `contrib/agy-global/statusline.js` outputs `harness v<ver>` (plus `↑<latest>`, `↻restart`, `⚠update blocked`) for harness-managed repos and empty output for non-harness repos.
- `agy-guard.js` blocks branch switches with another live session, blocks heavy commands when capacity is exceeded, blocks unranged oversized `.agents/**` reads with an outline, blocks bare `cat`/`ls` and `sleep`/poll loops (respecting `AGENT_GUARD_TOOLBLOCK=0`), writes `.agents/guard-events.jsonl`, runs `pruneLeases`/`backlog sync`/`harness-update refresh` on `SessionStart`, and writes a fallback checkpoint on `Stop`.
- `install-global` links the global `agy` freshness plugin into `~/.gemini/config/plugins/` and configures `statusLine` (without clobbering existing user `statusLine`); `doctor` audits both; `agent-harness run --agent agy --model fast --dry-run` plans `agy -p --model gemini-4-hydrogen-high`.
- `npm run lint`, `npm test`, `npm run test:pack`, and `npm run gates -- --phase=process` all pass.

## Boundaries

- In scope: `contrib/agy-global/**`, `templates/scripts/qa/agy-settings-merge.js`, `templates/.agents/plugins/agent-harness/hooks/agy-guard.js`, `bin/agent-harness.js`, `tests/agy-coexistence.test.js`, `package.json`, `CHANGELOG.md`, `README.md`.
- Out of scope: Phase 2 cross-CLI cost/transcript ingestion into `provider-stats.js` (deferred).

## Open questions

- none.
