# Antigravity CLI (`agy`) Harness Coexistence Rules

Plugin-scoped rules loaded only by `agy` (never billed to OpenCode). Follow root `AGENTS.md`, `.agents/rules/00-operating.md`, and `.agents/rulebook.md` with these CLI mappings:

## Tool Map (OpenCode -> `agy`)
- `orient` -> `node scripts/orient.js` (`--brief` runs on `SessionStart`)
- `gates` -> `node scripts/qa/run-gates.js --phase=quick|pre-push`
- `where` -> `node scripts/qa/where.js <term>`
- `diff` -> `node scripts/qa/diff.js`
- `outline` -> `node scripts/qa/outline.js <file>`
- `backlog_*` -> `node scripts/backlog.js <cmd>`
- `checkpoint_*` -> `node scripts/checkpoint.js write|resume`
- `wait` -> `node scripts/wait-for.js`
- `todowrite` -> `update_steps`
- `dispatch_persona` / `subagent` -> `invoke_subagent` (pass persona skill path + six-field spec + `Model` below)

## Worktree CWD Contract
`run_command` has no `workdir` parameter. Prefer launching inside the feature worktree via `node scripts/backlog.js worktree <id> --open --agent agy [--model <id|alias>]`. When operating from another directory, use `git -C <worktree>` and explicit worktree paths — never edit code in the main checkout.

## Gemini AI Pro Model & Subagent Routing
- Global default: `gemini-pro-orchestrator-neon` (planner + fast executor split).
- Launch aliases: `default`/`orchestrator` -> `gemini-pro-orchestrator-neon`; `fast`/`coder` -> `gemini-4-hydrogen-high`; `neon` -> `gemini-4-neon-high`; `architect`/`pro` -> `gemini-pro-orchestrator`; `carbon` -> `gemini-4-carbon-high`; `xhigh` -> `gemini-4-neon-xhigh`; `flash` -> `gemini-3.8-flash-high`; raw IDs (e.g. `claude-opus-5-5-high`) pass verbatim.

| Harness Persona | `invoke_subagent` `Model` |
|---|---|
| `system-architect`, `security-engineer`, `planner`, `qa-architect`, `falsifier` | `pro` |
| `frontend-engineer`, `mobile-engineer`, `diagnostics-expert`, `devops-engineer`, `data-engineer`, `product-manager`, `ui-designer` | `inherit` (or `flash` for narrow T1/T2) |
| `qa-runner`, `docs`, `features` | `flash` |
| `handoff`, `research` (bounded explore) | `flash_lite` |

## Cross-CLI Quota, Escalation & Handoffs
- **No silent downgrade**: announce every mid-session `/model` switch (escalation or quota downshift) in chat and log it in `## Dispatch log` (include `model_escalation_evidence:` for `carbon` / `xhigh` / `claude-opus-5-5`).
- **5-hour quota throttle**: downshift explicitly (`/model gemini-4-hydrogen-high`) for T0/T1, OR write a checkpoint (`node scripts/checkpoint.js write --feature <id> ...`) and resume immediately in `opencode` inside the same worktree (and vice versa).
- **Handoff metadata**: record `session: agy:<conversationId>` and the real Gemini model ID in `.agents/handoffs/<feature-id>.md`.
