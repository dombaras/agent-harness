# F-084 — plan

## Value-first sequence

1. **Global `agy` auto-freshness plugin (`contrib/agy-global/agent-harness-freshness/`)**: mirror `contrib/global-plugins/harness-freshness.ts` for Antigravity's `~/.gemini/config/plugins/` — `SessionStart` + throttled `PreInvocation` (15m), auto-running `agent-harness update --target <tree>` (commit + push) on stale `main`, fast-forwarding clean worktrees, writing shared `.serve/harness-{update,freshness}.json`, and injecting notices via `injectSteps` (`systemMessage` + `metadata.user_markdown`).
2. **Global `agy` persistent version badge (`contrib/agy-global/statusline.js` + `agy-settings-merge.js`)**: read `.harness.json` + `.serve/harness-{update,freshness}.json` using the exact same `formatHarnessBadge` logic as OpenCode's `harness-version`, and wire `statusLine` (`stack_with_default: true`) non-destructively in `mergeAgySettings` / `install-global` / `doctor`.
3. **Close `agy-guard.js` parity gaps**: add branch-switch guard, machine capacity guard (`capacity-lib.js`), oversized `.agents/**` state-doc pre-read guard (`F-059`), shell hygiene blocks (`repeatInspectBlock`, `pollCommand`) + `.agents/guard-events.jsonl`, `SessionStart` housekeeping (`pruneLeases`, detached `backlog sync` + `harness-update.js refresh --force`), and `Stop` fallback checkpoint (`checkpoint-fallback.js`).
4. **Autonomous loop parity (`bin/agent-harness.js` `runCommand`)**: support `--agent opencode|agy` and `--model <id|alias>` in `agent-harness run` (and `--feedback`).
5. **Tests, docs, and `v0.7.1` release**: expand `tests/agy-coexistence.test.js`, update `package.json` (`lint` + `0.7.1`), `CHANGELOG.md`, and `README.md`, verify all gates, and finalize.

## Product concepts applied

- **Shared on-disk state, zero drift**: both CLIs read and write the exact same `.serve/harness-update.json`, `.serve/harness-freshness.json`, `.serve/sessions/`, and `.agents/guard-events.jsonl` contracts.
- **Non-destructive stacking**: `statusLine` uses `stack_with_default: true` and never overwrites a user's existing custom `statusLine`.
- **Fail-closed auto-deploy**: global auto-update never overwrites hand-edited harness files, diverged branches, or overlapping dirty worktrees.
