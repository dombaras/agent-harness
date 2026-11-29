# F-091 — Unified Runtime Phase 4: `agy` Runtime Governance & Bounded-Context Auto-Resume (v0.8.4)

status: in-progress

## Actor(s)

- An Antigravity CLI (`agy`) developer or orchestrator: expects `PreToolUse` to transparently reroot code edits and shell commands into an active linked feature worktree instead of blocking, `PostToolUse` and `PreInvocation` to track loops, repeated failures, `no_state` turns, `update_steps` todo discipline, and turn/token budget bands into `.serve/sessions/agy_<id>.state.json` and `.agents/context-resume.json`, and `Stop` to enforce one bounded verification/checkpoint continuation when code was modified without a passing gate.
- An automated `agent-harness run --agent agy` operator: expects `--output-format stream-json` parsing so phase failures are classified accurately via `isTechnicalFailure` (stopping immediately on network/auth/quota/resource errors) and context overflows or clean budget crossings resume seamlessly across phases.
- An OpenCode developer or CI runner: expects existing OpenCode plugins (`context-guard.ts`, `context-resume`), prompt-prefix files (`AGENTS.md`), and OpenCode compatibility gates to stay untouched and 100% green.

## Need

Phase 3 (`F-090`) unified cross-CLI telemetry, yet `agy` still lacked runtime governance parity with OpenCode's `context-guard.ts`:
1. `agy-guard.js` denied main-checkout edits/commands even when the session already owned a linked feature worktree pointer (`.serve/sessions/<sid>.worktree`), whereas OpenCode transparently rerooted them.
2. `agy-guard.js` had no `PostToolUse` or `PreInvocation` lifecycle tracking, leaving loop detection, same-failure detection, `no_state` turn counting, `update_steps` todo discipline, transcript token reading, turn-band tracking, and `.agents/context-resume.json` auto-resume inactive in `agy`.
3. `agy` `Stop` wrote a fallback checkpoint on stop without checking whether modified code lacked a passing verification gate (`test:quick`) or resumable checkpoint.
4. `agent-harness run --agent agy` ran `agy -p` in plain text mode without `--output-format stream-json`, preventing structured failure classification (`isTechnicalFailure`), context-overflow detection, and session ID extraction.

## Outcome

- `templates/scripts/qa/lease-lib.js` (+ deployed copy) ignores `.state.json` and `.persona.json` sidecars in `readLeases` and cleans `.state.json` in `clearLease` / `pruneLeases`.
- `templates/scripts/qa/context-guard-core.js` (+ deployed copy) adds `SESSION_STATE_SCHEMA = 1` state serialization/deserialization, `agy` tool materiality/exemption/`update_steps` todo parity, pure worktree reroot helpers (`rewriteAgyCommandForWorktree`, `rewriteAgyFilePathForWorktree`), and bounded Stop verification continuation policy (`isVerificationGateCommand`, `shouldContinueOnStop`) while keeping OpenCode wording unchanged.
- `templates/.agents/plugins/agent-harness/hooks.json` and `agy-guard.js` (+ deployed copies) wire `PreToolUse` `overwrite` worktree rerooting, `PostToolUse` / `PreInvocation` persistent state governance, deduplicated cache-safe `injectSteps` (with zero `metadata.user_markdown`), `.agents/context-resume.json` auto-resume aligned with `F-082`, and bounded `Stop` verification continuation.
- `templates/scripts/qa/run-loop-core.mjs` (+ deployed copy) and `bin/agent-harness.js` upgrade `agent-harness run --agent agy` with `--output-format stream-json` parsing and structured failure/overflow classification.

## Acceptance criteria

- `agy-guard.js` reroutes `edit_file`/`write_file`/`replace_file_content`/`multi_replace_file_content`/`write_to_file` and `run_command` into the session's active linked worktree via `PreToolUse` `overwrite` and logs `kind: "reroot"`.
- `PostToolUse` and `PreInvocation` persist per-session state under `.serve/sessions/agy_<id>.state.json`, track loops, failures, `no_state`, `update_steps`, transcript tokens, and turn bands, inject deduplicated `systemMessage` nudges without `metadata.user_markdown`, and write `.agents/context-resume.json` (preserving batch handoff stems per `F-082`).
- `Stop` returns `{ decision: "continue", reason }` at most once per unverified code edit cycle (`continuationActive`, child sessions, terminal reasons, budget bands, and `AGENT_AGY_STOP_VERIFY=0` are never blocked).
- `agent-harness run --agent agy` invokes `--output-format stream-json`, parses NDJSON events cleanly, stops immediately on technical failures, and resumes cleanly across context boundaries.
- Live dual-CLI smoke oracle and full test/process gates (`lint`, `test:agy`, `test:quick`, `test`, `test:pack`, `test:prefix`, `test:opencode-compat`, `test:qa-plan`, `test:wiring`, `test:governance`, `test:docs`, `check-product`) pass.

## Boundaries

- In scope: `templates/scripts/qa/{lease-lib.js,context-guard-core.js,run-loop-core.mjs}`, `templates/.agents/plugins/agent-harness/{hooks.json,hooks/agy-guard.js}` (+ deployed copies), `bin/agent-harness.js`, `tests/agy-governance.test.js`, `tests/agy-coexistence.test.js`, `package.json` (`0.8.4`), `CHANGELOG.md`, `.agents/{features/f-091,qa-plans/F-091.md,handoffs/F-091.md}`.
- Out of scope: `heal-act.js` T1 repair dispatch and `orchestrator-lib.js` `/swarm` integration (`F-092`), edits to `templates/.opencode/**` / `.opencode/**` or always-loaded prefix files (`AGENTS.md`, `00-operating.md`).

## Open questions

- none.
