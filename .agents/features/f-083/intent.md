# F-083 — Antigravity CLI Coexistence & Model Routing (v0.7.0, Phase 0 + Phase 1)

status: in-progress

## Actor(s)

- A developer running harness-managed repositories with both OpenCode CLI (`opencode-go`) and Antigravity CLI (`agy` + Gemini AI Pro): wants to switch mid-feature across CLIs without losing guardrails, session leases, skills, or checkpoints.
- An OpenCode-only developer or CI environment where `agy` is absent: must experience zero regressions, zero broken gates, and zero extra prompt tokens billed to OpenCode.

## Need

Harness-managed repositories currently ship native plugins, leases, guardrails, and worktree launchers only for OpenCode V2. Running `agy` on the same repository lacks skill discovery for `.opencode/skills/*`, lacks shared `.serve/sessions/` leases (blind to `test:concurrency` and `serve.js` ownership), lacks pre-tool safety guards (`pkill -f`, `sudo`, credentials, `main`-checkout code edits), lacks global `agy` settings defaults/denies, and cannot launch a worktree directly into `agy --model <alias>`.

## Outcome

`opencode-agent-harness` v0.7.0 delivers first-class CLI coexistence (Phase 0 + Phase 1):
- `agent-harness install-global` automatically merges safe managed allow/deny permissions and the default Gemini AI Pro orchestrator model (`gemini-pro-orchestrator-neon`) into `~/.gemini/antigravity-cli/settings.json` when `agy` is on `PATH` (preserving existing user choices unless `--agy-model` is passed, with `--no-agy` opt-out).
- `agent-harness init`/`update` deploys `.agents/skills.json` and the native `.agents/plugins/agent-harness/` plugin (manifest, hooks, `agy-guard.js`, plugin-scoped `rules/AGENTS.md`) with full hash tracking in `.harness.json` and zero bytes added to OpenCode's prefix.
- `lease-lib.js` accepts an explicit ancestor `meta.pid` so `agy_<conversationId>` leases accurately reflect the live `agy` process birth token across `test:concurrency`, `orient`, and `serve.js`.
- `backlog worktree <id> --open --agent agy [--model <id|alias>]` launches `agy` directly in the isolated worktree with resolved model aliases.
- `agent-harness doctor` and `agent-harness dogfood` check and link the Antigravity coexistence surfaces cleanly.

## Acceptance criteria

- Given `lease-lib.writeLease(root, "agy_x", { pid })` with a live or dead PID, `leaseStatus` computes `birthToken(pid)` for that explicit PID and `touchLease` forwards `meta` on re-creation.
- Given an existing `~/.gemini/antigravity-cli/settings.json` with `trustedWorkspaces` and custom rules, `mergeAgySettings` sets `"model": "gemini-pro-orchestrator-neon"` only when unset (or overrides on explicit `opts.model` with alias resolution), unions managed allow/deny rules idempotently, and `auditAgySettings` fails before merge and passes after.
- Given `SessionStart`, `PreToolUse`, and `Stop` hook payloads (including a real piped stdin/stdout spawn), `agy-guard.js` writes/heartbeats `.serve/sessions/agy_<id>.json`, injects `orient --brief` (plus worktree checkpoint when in a linked worktree), blocks `pkill -f`, `sudo`, credential paths, `main`-branch code edits, and `.harness.json`-tracked edits, defers with `{}` on allowed calls, and reaps orphaned serves on idle `Stop`.
- Given `backlog worktree <id> --open --agent agy --model fast`, the resolved launch command is `agy --model gemini-4-hydrogen-high`; default stays `opencode`; invalid `--agent` is rejected.
- Given `agent-harness init` into a fresh repo, `.agents/skills.json` and `.agents/plugins/agent-harness/**` are deployed and hash-tracked in `.harness.json`, while `test:dispatch`, `test:opencode-compat`, `test:prefix`, `npm run lint`, `npm test`, and `npm run test:pack` stay 100% green.

## Boundaries

- In scope: Phase 0 (global `agy` settings merge + default model + `install-global` / `doctor`) and Phase 1 (native `agent-harness` Antigravity plugin, `skills.json`, `lease-lib` explicit PID, `backlog worktree --agent/--model`, `dogfood`, tests, docs, v0.7.0 bump).
- Out of scope: Phase 2 unified cross-CLI telemetry/cost reporting, IDE/desktop surfaces, and downstream rollout to external repos.

## Open questions

- none (all decisions locked in approved plan).
