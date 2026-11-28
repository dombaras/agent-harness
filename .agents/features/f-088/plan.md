# F-088 — plan

## Value-first sequence

1. **Eliminate `agy` `SessionStart` proto panic & startup stalls (`contrib/agy-global/agent-harness-freshness/`)**: strip `metadata.user_markdown` from `injectNotice()` and move `npm view` (`--bg-npm-probe`) and stale `main` `agent-harness update` (`--bg-update-main`) into detached background workers with one-shot pending notice delivery on the next hook call.
2. **Add runtime-aware `agy` dialect hints (`outline-lib.js`, `context-guard-core.js`, `agy-guard.js`)**: parameterize `runtime: "agy" | "opencode"` so OpenCode stays 100% byte-identical while `agy` receives `read_file(Path, StartLine, EndLine)`, `node scripts/qa/outline.js`, `node scripts/wait-for.js`, and `git -C <worktree>` hints; sync deployed copies with `templates/`.
3. **Regression tests, dual-CLI live oracles, and `v0.7.5` release**: expand `tests/agy-parity.test.js`, `tests/outline.test.js`, and `tests/agent-harness.test.js`, wire `test:agy`, bump `package.json` to `0.7.5`, verify all gates + live `agy`/`opencode` oracles, and finalize.

## Product concepts applied

- **Shared core + thin runtime adapters**: `context-guard-core.js` and `outline-lib.js` stay single-source-of-truth while adapting tool syntax per `runtime` with zero cross-CLI prefix tax.
- **Non-blocking hooks with durable notice delivery**: `SessionStart` and `PreInvocation` never block on network or update spawns; background results surface cleanly once on the next invocation.
- **Zero OpenCode regression**: default and `"opencode"` code paths remain byte-identical and verified by `test:opencode-compat` and `test:prefix`.
