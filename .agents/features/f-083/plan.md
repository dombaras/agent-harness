# F-083 — plan

## Value-first sequence

1. **Shared lease primitive (`templates/scripts/qa/lease-lib.js`)**: allow explicit `meta.pid` in `writeLease` and forward `meta` in `touchLease` so external hook processes can anchor leases to their live ancestor `agy` PID without altering OpenCode's default `process.pid` behavior.
2. **Phase 0 pure settings merger (`templates/scripts/qa/agy-settings-merge.js`)**: implement zero-dependency merge, alias resolution, and audit for `~/.gemini/antigravity-cli/settings.json` (default model `gemini-pro-orchestrator-neon`, managed allow/deny rules, non-destructive preservation of user settings).
3. **Phase 1 native Antigravity plugin & skill bridge (`templates/.agents/skills.json`, `templates/.agents/plugins/agent-harness/{plugin.json,hooks.json,hooks/agy-guard.js,rules/AGENTS.md}`)**: expose `.opencode/skills`, wire lifecycle hooks (`SessionStart`, `PreToolUse`, `Stop`) reusing `lease-lib.js` and `context-guard-core.js`, and add plugin-scoped `agy` operating rules + model routing table with zero bytes billed to OpenCode.
4. **Worktree launcher & CLI integration (`templates/scripts/backlog.js`, `bin/agent-harness.js`)**: support `--agent opencode|agy` and `--model <id|alias>` in `backlog worktree --open`; wire `install-global`, `doctor`, `dogfood`, and `--help` in `bin/agent-harness.js`.
5. **Verification, docs, and release (`tests/agy-coexistence.test.js`, `package.json`, `CHANGELOG.md`, `README.md`)**: prove every unit, hook-spawn, launcher, and deploy/OpenCode-parity invariant; bump version to `0.7.0`; run full gates (`lint`, `test`, `test:pack`, `gates --phase=pre-push`) and finalize.

## Product concepts applied

- **Single source of truth for rules and leases**: `agy-guard.js` reuses `scripts/qa/lease-lib.js` and `scripts/qa/context-guard-core.js` directly from the target repository instead of duplicating guard logic.
- **Zero-cost OpenCode parity**: plugin-scoped `rules/AGENTS.md` and `.agents/skills.json` add 0 bytes to OpenCode's prompt prefix and preserve 16:16 persona/skill parity in `test:dispatch`.
- **Non-destructive machine config**: `install-global` backs up `settings.json`, preserves `trustedWorkspaces` and existing model choices, and skips cleanly on OpenCode-only machines.
