# Unified Runtime Roadmap (OpenCode + Antigravity CLI)

Canonical architecture and bootstrap-first delivery plan for running a **single unified `agent-harness`** across **OpenCode** and **Antigravity CLI (`agy`)** — optimizing for each runtime's native agentic strengths with zero OpenCode regression and zero cross-CLI prefix tax.

Tracked under the `unified-runtime` epic in [BACKLOG.md](../BACKLOG.md) (`F-088`–`F-092`).

---

## Architecture Decision: One Unified Harness (Core + Thin Adapters)

**Decision:** Keep **one unified harness** composed of a runtime-agnostic deterministic core plus two thin, isolated runtime adapters. Do **not** split into separate OpenCode and `agy` harnesses.

Splitting would duplicate SDLC gates, backlog/worktree isolation, checkpoints, and self-healing policy, and would break seamless mid-feature `agy ↔ opencode` handoffs across 5-hour quota throttles or provider outages.

| Layer | Responsibility | Location | Cross-CLI Cost |
|---|---|---|---|
| **1. Shared Deterministic Core** | SDLC gates (`test:quick`, `test:qa-plan`, `test:product`, `test:diagnosis`, `test:docs`, `test:governance`), `BACKLOG.md`, worktree & lease isolation, WSL2 capacity envelope, checkpoints, `finalize`, self-healing policy & breakers, pure decision modules, canonical persona `SKILL.md`s | `templates/scripts/**`, `templates/.agents/{skills,memory,rules,playbooks}/`, `templates/AGENTS.md` | Shared once |
| **2. OpenCode Adapter** | Warm in-process TS plugins ([context-guard.ts](../.opencode/plugins/context-guard.ts), [dispatch.ts](../.opencode/plugins/dispatch.ts), context-resume, harness-version), 16 `.opencode/agents/*.md` (per-persona model pins + path-glob write ACLs), `opencode.db` telemetry reader | `templates/.opencode/**`, `templates/opencode.json`, `contrib/global-plugins/` | **0 bytes billed to `agy`** |
| **3. Antigravity (`agy`) Adapter** | Native hooks ([agy-guard.js](../.agents/plugins/agent-harness/hooks/agy-guard.js), [freshness.js](../contrib/agy-global/agent-harness-freshness/hooks/freshness.js)), plugin rules ([AGENTS.md](../.agents/plugins/agent-harness/rules/AGENTS.md)), `statusLine`, `run_workflow` persona DAGs (`templates/.agents/workflows/`), `agy` transcript/DB reader | `templates/.agents/plugins/agent-harness/**`, `templates/.agents/workflows/**`, `contrib/agy-global/**` | **0 bytes billed to OpenCode** |

### Non-Regression Invariants

1. **Zero OpenCode regression:** `npm run test:opencode-compat`, `npm run test:prefix`, and OpenCode's exact prompt-prefix ceiling remain intact.
2. **No blind loops (`F-081` lesson):** Every phase closes with a **live end-to-end oracle on both `opencode` and `agy`** — unit tests over mocks are necessary, never sufficient.
3. **Native model economics per CLI:** OpenCode optimizes via per-persona model pins (`deepseek-v4-pro`, `gpt-6-luna`); `agy` optimizes via `Orchestrator (Neon)` inline for T0–T2 coding (built-in Neon planner → Hydrogen executor split) and reserves `run_workflow` / subagent fan-out for context isolation, parallel disjoint work, and independent review (`product-manager`, `system-architect`, `planner`, `qa-architect`, `falsifier`, `security-engineer`).

---

## Measured Baseline (2026-11-28)

Measured on the local WSL2 development host (`Linux 6.18.58`, 8 vCPU, 9.7 GiB RAM, Node `v24.22.3`, `agy 1.5.19`, `opencode v2.4.2`, harness `v0.7.4`):

- **Synchronous `agy` hook latency (5-run median):**
  - `agy-guard.js` `PreToolUse` (`read_file` / `edit_file`): **40.2–40.4 ms**
  - `agy-guard.js` `PreToolUse` (`run_command`): **43.7 ms**
  - `freshness.js` `PreInvocation` (throttled): **30.6 ms** (risk of 10–22 s stall when unthrottled on npm/update)
  - `orient.js --brief`: **206.4 ms**; `agy-guard.js` `SessionStart`: **309.2 ms**
  - `statusline.js --wrap`: **158.7 ms**
- **Prompt-prefix footprint:**
  - OpenCode observed session-start floor (`prefix-audit.js`): **11,507 tokens** (~66% system prompt + 22 custom tool schemas).
  - `agy` always-loaded rules: **~13.2 KB (~3.4K tokens)**; `00-operating.md` and `rulebook.md` are not auto-injected, and skills use progressive disclosure.
- **Observed session telemetry (`.agents/guard-events.jsonl` & `~/.gemini/antigravity-cli/brain/`):**
  - **0 / 10 `agy` conversations** dispatched subagents/personas (`sub=0`), vs. active persona dispatches in OpenCode.
  - Guard telemetry: **2,665 OpenCode events** (including `reroot` 737, `todo` 362, `tool-choice` 269, `no_state` 223, `band` 184, `auto-checkpoint` 53, `context-resume` 7) vs. **10 `agy` events** (`orient` 7, `tool-block` 3).
- **Live `agy` defects identified at baseline:**
  1. `freshness.js` `SessionStart` panics `agy 1.5.19` (`type mismatch: cannot convert string to message` in `utils.scrubMessage`) when injecting `metadata.user_markdown`, silently dropping restart/blocked notices.
  2. `agy-guard.js` oversized state-doc pre-read blocks return OpenCode's `read(filePath, offset, limit)` syntax instead of `agy`'s `read_file(Path, StartLine, EndLine)`.

---

## Bootstrap-First Roadmap (`v0.7.5` → `v0.9.0`)

Persona enforcement (`F-089`) is pulled forward right after the minimal hook-stability unlock (`F-088`) so Phases 3–5, `F-080`, and `F-082` are planned, QA-architected, and falsified by real enforced personas in `agy`. Because `run_workflow` agents execute as full main agents (triggering `SessionStart` and `PreToolUse` per persona), `F-088` lands first to prevent hook panics and wasted retries across every spawned persona.

### Phase 1 (`F-088`, `v0.7.5`, P1) — `agy` Hook Stability & Dialect Hygiene

- **Depends on:** —
- **Scope:**
  - Remove `metadata.user_markdown` from notice injection in [freshness.js](../contrib/agy-global/agent-harness-freshness/hooks/freshness.js) to eliminate the `agy 1.5.19` `SessionStart` proto scrub panic.
  - Keep `SessionStart` / `PreInvocation` strictly cache-reading (~30 ms) and spawn `npm view` / `agent-harness update` detached.
  - Pass `runtime: "agy" | "opencode"` into `context-guard-core.js` so `agy` receives `read_file(Path, StartLine, EndLine)` hints while OpenCode keeps its exact wording.
  - Keep `AGENTS.md` / `00-operating.md` within the existing `test:prefix` byte ceiling.
- **Done =** Both `agy` and `opencode` start cleanly with zero hook panics in `~/.gemini/antigravity-cli/log/`, `SessionStart` stays `<350 ms` on cache miss, and `test:prefix`, `test:opencode-compat`, and `test:agy` pass.

### Phase 2 (`F-089`, `v0.8.0`, P1) — Enforced `agy` Personas via `run_workflow`

- **Depends on:** `F-088`
- **Scope:**
  - Keep `.agents/skills/<persona>/SKILL.md` and `scripts/qa/dispatch-persona.js` as the single source of truth for persona contracts and write globs.
  - Ship `templates/.agents/workflows/persona_dispatch.py` and `templates/.agents/workflows/feature_pipeline.py` using `dispatch-persona.js` preflight + strict JSON-schema `finish` outputs (`{result, files_changed, evidence, deferred_risks}`) + `capacity-lib.js` concurrency limits.
  - Enforce persona path-glob write ACLs (e.g., `planner` writes `.agents/features/*/plan.md` only; `falsifier` is read-only) and workflow parent/child lease recognition inside [agy-guard.js](../.agents/plugins/agent-harness/hooks/agy-guard.js).
  - Leave OpenCode's 16 `.opencode/agents/*.md` and `dispatch.ts` untouched with zero cross-CLI prefix bytes.
- **Done =** Live T2 smoke in `agy` dispatches `planner` + `qa-architect` + `falsifier` via `run_workflow`, rejects an out-of-scope write attempt in `agy-guard.js`, and records a valid `## Dispatch log` passing `npm run test:governance`, while OpenCode's `dispatch_persona` path passes unchanged.

### Phase 3 (`F-090`, `v0.8.1`, P1) — Cross-CLI Telemetry & Model Optimization

- **Depends on:** `F-089`
- **Scope:**
  - Add `scripts/qa/agy-store-lib.js` reading `~/.gemini/antigravity-cli/conversation_summaries.db` and `brain/*/transcript.jsonl` into the normalized session schema used by [provider-stats.js](../scripts/qa/provider-stats.js).
  - Unify `provider-stats.js`, `session-recon.js`, `report.js`, and `kpi-lib.js` across both runtimes (`--runtime opencode|agy|all`), tracking `Orchestrator (Neon)` handoff ratio (`exit_plan_mode`), persona dispatch usage, hook denials, and cost/turn efficiency.
- **Done =** `npm run report -- --cost --since=7d` and `npm run report:recon` report both `opencode` and `agy` sessions side by side on this machine, `heal report` ingests both, and OpenCode-only fixtures stay green.

### Phase 4 (`F-091`, `v0.8.5`, P1) — `agy` Runtime Governance & Bounded-Context Auto-Resume

- **Depends on:** `F-090` (pairs with `F-082`)
- **Scope:**
  - Extract shared turn, loop, `no_state`, and context-band tracking in `context-guard-core.js` backed by per-session state under `.serve/sessions/agy_<id>.state.json`.
  - Add `PreToolUse` `overwrite` worktree rerooting, `PostToolUse` / `PreInvocation` governance writing `.agents/context-resume.json` (aligned with `F-082` turn-60 resume), and a bounded `Stop` inner verification continuation (`{"decision": "continue"}`) when modified code lacks passing `test:quick` or a checkpoint.
  - Upgrade `agent-harness run --agent agy` with `--output-format stream-json` for structured failure classification (`isTechnicalFailure` in [run-loop-core.mjs](../scripts/qa/run-loop-core.mjs)) and clean phase resets.
- **Done =** Live multi-phase smoke runs on both `agent-harness run --agent agy` and `agent-harness run --agent opencode` cross a budget boundary, write `.agents/context-resume.json`, resume cleanly, and emit matching `.agents/guard-events.jsonl` telemetry.

### Phase 5a (`F-092`, `v0.8.8`, P2, done) — Runtime-Pluggable T1 Dispatch

- **Depends on:** `F-091`, `F-080`
- **Shipped:**
  - Runtime choice, argv shaping, quota classification, and failover consent are pure functions in [heal-act.js](../scripts/qa/heal-act.js); `heal run --agent opencode|agy|auto` dispatches one bounded repair in an isolated `heal/<id>` worktree.
  - The item's own playbook command is re-run in the worktree and only exit 0 reaches `verified`; T1 still stops at the human approval gate with a full audit trail.
  - `auto` is the only failover consent and only on a quota/funds stop; every technical failure stops, and the default path stays prepare-only.
- **Done =** Deterministic stub drill proves red→green, quota-only failover, and the approval stop; live model parity is the 5b oracle.

### Phase 5b (`F-099`, `v0.9.0`, P2, shipped) — Parallel Delivery & Live Dual-CLI Drill

- **Depends on:** `F-092` (5a dispatch contract), `F-091`, `F-073`
- **Shipped:**
  - [orchestrator-worker.js](../scripts/qa/orchestrator-worker.js) runs one admitted job on `opencode` or `agy` through the shared 5a invocation contract; `auto` is the only quota/funds failover consent.
  - `orchestrator work --feature <id> [--runtime opencode|agy|auto]` stays default OFF, claims `admitted → running` single-flight, and stops at `ready` (never lands).
  - The systemd `agent-heal-<slug>.timer` remains the single scheduler and passes `--agent` to the same `heal run`. `agy 1.5.25` has no native `schedule` subcommand, recorded as an upstream gap rather than shimmed.
- **Done =** End-to-end live drill on both `agy` and `opencode`: inject a real failing test → `heal watch` dedupes & routes → prepares isolated `heal/<id>` worktree → executes bounded T1 repair → verifies red→green + `test:wiring`/`test:qa-plan` → stops at human approval gate with full audit trail.

---

## Existing Backlog Alignment

| Existing Row | Relationship to `unified-runtime` |
|---|---|
| `F-080` (P1) | Prerequisite for `F-092`: produces real gate/doctor/nightly signals so `heal watch` is never blind. |
| `F-082` (P1) | Pairs with `F-091`: aligns turn-60 checkpoint auto-resume across both OpenCode and `agy`. |
| `F-073` (P2) | Extended in `F-092`: `orchestrator-lib.js` parallel builder/scout slots map onto `agy` `/swarm` + `run_workflow`. |
| `F-079` (P2) | Extended in `F-092`: deployed-repo drift repair and continuous improvement feed unified `agy` + `opencode` KPIs. |
| `F-081` (P2) | Governing invariant: enforces live dual-CLI end-to-end oracles before closing any phase. |
