# F-088 — Unified Runtime Phase 1: `agy` Hook Stability & Dialect Hygiene (v0.7.5)

status: in-progress

## Actor(s)

- A developer running Antigravity CLI (`agy`) on harness-managed repos (and spawned `run_workflow` persona subagents in Phase 2): expects `SessionStart` and `PreInvocation` hooks to start fast (< 350 ms), never panic, deliver harness update notices reliably, and block oversized/unsafe actions with `agy`-native tool instructions (`read_file`, `StartLine`/`EndLine`, `node scripts/qa/outline.js`, `node scripts/wait-for.js`, `git -C <worktree>`).
- An OpenCode developer or CI runner: expects zero regressions and byte-identical OpenCode guard prompts.

## Need

Baseline telemetry and logs (`cli-20261128_161518.log`, `cli-20261128_190129.log`, and `docs/unified-runtime-roadmap.md` §Phase 1) identified three blockers before `agy` persona workflows can run cleanly:
1. `freshness.js` injected `metadata.user_markdown` inside `systemMessage`, triggering an `agy 1.5.19` protobuf scrub panic (`type mismatch: cannot convert string to message` in `utils.scrubMessage`) and silently dropping restart/blocked notices.
2. `freshness.js` ran synchronous `npm view` (up to 10 s) and `agent-harness update` (up to 22 s) on the `SessionStart` / `PreInvocation` hook path, risking multi-second startup stalls.
3. `agy-guard.js` emitted OpenCode-specific `read(filePath, offset, limit)`, `outline`, `wait` tool, and `workdir` hints instead of `agy`-native tool syntax.

## Outcome

- `freshness.js` omits `metadata.user_markdown` from all `injectSteps` notices so `agy 1.5.19` ingests `SessionStart` and `PreInvocation` notices with zero proto panics.
- `freshness.js` `SessionStart` / `PreInvocation` stay strictly cache-reading (~44–60 ms) by offloading `npm view` (`--bg-npm-probe`) and `agent-harness update` (`--bg-update-main`) into detached background workers and surfacing background completion/failure notices once on the next hook call.
- `outline-lib.js` and `context-guard-core.js` accept `runtime: "agy" | "opencode"`, and `agy-guard.js` passes `{ runtime: "agy" }` so `agy` receives native `read_file(Path, StartLine, EndLine)`, `node scripts/qa/outline.js`, `node scripts/wait-for.js`, and `git -C <worktree>` hints while OpenCode's wording stays byte-identical.
- `npm run test:agy` is wired in `package.json` and `package.json` is bumped to `0.7.5`.

## Acceptance criteria

- Zero `metadata.user_markdown` emissions and zero `utils.scrubMessage` hook panics in `~/.gemini/antigravity-cli/log/cli-*.log`.
- Cold cache-miss `freshness.js` `SessionStart` completes in `< 150 ms` (measured 44–60 ms) and spawns detached background workers without blocking.
- `agy-guard.js` emits `read_file(Path, StartLine, EndLine)` and `node scripts/qa/outline.js` on oversized `.agents/**` reads and `node scripts/wait-for.js` / `git -C <worktree>` on shell/main-checkout blocks, while OpenCode outputs remain byte-identical.
- `npm run lint`, `npm run test:agy`, `npm test`, `npm run test:pack`, `npm run test:prefix`, `npm run test:opencode-compat`, `npm run test:product`, `npm run test:docs`, and `npm run test:qa-plan` all pass.

## Boundaries

- In scope: `contrib/agy-global/agent-harness-freshness/{hooks/freshness.js,hooks.json}`, `templates/scripts/qa/{outline-lib.js,context-guard-core.js}`, `templates/.agents/plugins/agent-harness/hooks/agy-guard.js` (plus synced deployed copies), `package.json`, `CHANGELOG.md`, `tests/{agy-parity,outline,agent-harness}.test.js`.
- Out of scope: `run_workflow` persona enforcement (`F-089`), cross-CLI telemetry ingestion (`F-090`), and `agy` turn-60 auto-resume (`F-091`).

## Open questions

- none.
