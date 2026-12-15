# BACKLOG — canonical task list

Single source of truth for **all** open work: features, bugs, follow-ups, audits,
roadmaps, ideas. Every other list (`.agents/features/INDEX.md`,
`.agents/memory/todo.md`, historical docs) points here. One row per task — if it's
not a row, it doesn't exist.

**Status ladder:** `backlog → ready → in-progress → testing → shipped → archived`,
plus `frozen` (parked — keep a *why* and a *reopen condition*, never delete).
The board maps status to section: `backlog`/`ready` → **Open**,
`in-progress`/`testing` → **In progress** (active work), `shipped`/`archived` →
**Archive**, `frozen` → **Frozen**. A **Queued** row is a ready-to-pull lane:
`backlog queue <id>` allocates an `Open` row into it, and `/next` (or
`backlog next --take`) pulls the top-priority Queued row into `In progress`.
**Priority (`P`):** `P1` blocking · `P2` important · `P3` nice-to-have · `P4` later.
Priority applies to open/queued rows only. **Evidence** = a pointer
(file/log/ticket/words), never a re-derivation. **Epic** = a declared `## Epics`
key (or `?` when unassigned). **Depends on** = comma-separated row IDs that must
be archived before this row is picked up (`?` when none); `/next`/`take`/`worktree`
skip or refuse a row whose dependencies aren't archived. Leave `?` where unknown —
don't invent.

> Updated in the same session the work happens. Pick up a row by moving it
> `Open`/`Queued` → `In progress`; archive `shipped` rows; freeze don't-delete.
> Historical design docs are aspirational — verify against live code.

## Epics

Group work into logical containers. Declare an epic here (`Key` / `Label` / `Goal`),
then set a row's `Epic` cell to the key — or leave `?` when unassigned. Editable
in-file; no code change needed.

| Key | Label | Goal |
|---|---|---|
| inquiry-capability | Inquiry capability | Reliable root-cause discovery, independent falsification, outcome-based done, and attempt memory for future work. |
| context-economy | Context economy | Cut the repeated token cost of session orientation and state loading: static prefix, rulebook auto-injection, checkpoint size, and progressive disclosure for large state docs. |
| parallel-orchestration | Parallel orchestration | Run independent feature pipelines concurrently under a deterministic, resource-aware control plane: queue, admission, leases, one lander, conflict control, and crash recovery. |
| unified-runtime | Unified runtime (OpenCode + agy) | One unified agent-harness core with thin OpenCode and Antigravity CLI adapters: zero cross-CLI prefix tax, enforced personas, unified telemetry, bounded-context governance, and dual-runtime self-healing. |
| console-loop | Console agentic loop | Make the superadmin console a truthful control center: backlog rows flow into the factory, the operator can allocate/supervise autonomous work, and board vs factory state is one traceable lifecycle. |

## Active / next

- _the next few picks (optional): cite each as `ID (P)`._

## In progress

Active work — rows a session has picked up and is working on right now. Move a row
here from `Open`/`Queued` the moment a session starts dealing with it (cite the
session's handoff), and move it to `Archive (shipped · done)` when it ships — or
back to `Open` if it stalls.

| ID | Epic | Task | Handoff |
|---|---|---|---|

_Rows: `| F-004 | epic-key | short desc | .agents/handoffs/F-004.md (or \`?\`) |`_

## Queued

Sorted by priority (P1 → P4). Ready-to-pull work allocated to a worker.

| ID | P | Epic | Task | Evidence | Depends on |
|----|---|------|------|----------|------------|
| | | | | | |

_Rows: `| F-005 | P2 | epic-key | short desc | pointer, never a re-derivation | F-004 |`_

## Open

Sorted by priority (P1 → P4).

| ID | P | Epic | Task | Evidence | Depends on |
|---|---|---|---|---|---|
| F-096 | P2 | ? | [heal:gate:3e3fc377] [gate] gate process failed (product/T1) | recurrence of heal-gate-3e3fc377 | ? |
| F-102 | P2 | ? | [heal:gate:3ceca075] [gate] gate process failed (product/T1) | recurrence of heal-gate-3ceca075 | ? |
| F-130 | P2 | unified-runtime | [heal] heal dispatch defects found live: (1) integrity diff computed with git diff HEAD so an agent that commits bypasses the F-108 oracle check; (2) prepareT1 does not provision node_modules/mobile deps/prisma generated, forcing the repair agent to improvise | scripts/qa/heal-act.js:560 (git diff HEAD after agent commit -> sha256 of empty); heal worktree had no node_modules until manual symlinks; observed 2026-12-07 heal-ci-3e7e8877 | ? |
| F-132 | P2 | ? | [feedback:ci:32587171] [ci] CI failed @ f4b56b0 (product/low) | fb-ci-32587171 · product/low · auto-fix · https://github.com/dombaras/agent-harness/actions/runs/48403685181 | ? |
| F-137 | P2 | ? | [feedback:ci:afc78a97] [ci] CI failed @ a989667 (product/low) | fb-ci-afc78a97 · product/low · auto-fix · https://github.com/dombaras/agent-harness/actions/runs/48765694622 | ? |
| F-145 | P2 | ? | [feedback:ci:928bc8ec] hardening flake hardening: CI failed @ d6f0b27 (owner unassigned, expires 2026-12-25) | feedback fb-ci-928bc8ec · https://github.com/dombaras/agent-harness/actions/runs/48788857011 | ? |
| F-151 | P2 | ? | [feedback:ci:53ff00e5] [ci] CI failed @ d9e23af (product/low) | fb-ci-53ff00e5 · product/low · auto-fix · https://github.com/dombaras/agent-harness/actions/runs/48872587860 | ? |
| F-156 | P2 | parallel-orchestration | orchestrator take: a transient board read is reported as 'not an eligible board row' — retry the read once and name the board failure instead of claiming the row is missing | harness console take F-398 failed 2026-12-11 23:29 while agent-board.service logged 'Connection terminated due to connection timeout' (Neon); take created no worktree/job and left the row Queued. Repro: BACKLOG_API_URL=http://127.0.0.1:9 node scripts/orchestrator.js take --feature F-371 --dry-run -> 'not an eligible board row'. templates/scripts/orchestrator.js:109 boardRows collapses any read failure to []; cmdTake uses it for the eligibility check. | ? |
| F-160 | P2 | ? | [heal] auto-close/auto-archive gaps: activation-quarantined items never re-resolved; board reconcile reads legacy file board, not the shared service (ADR 0001) | Found live on LibraryOS F-398 (2026-12-12): heal item heal-doctor-c9930977 was quarantined 2026-12-07 ('activation: waiting for the first nightly artifact'); the source re-ran green (doctor 0 failures) but 'heal run --no-repair --refresh-sources --json' gave signals_resolved:0, board_resolved:0. Cause (a): templates/scripts/heal.js resolveItems skips state 'quarantined' as well as 'closed'. Cause (b): heal.js boardRows() spawns 'backlog.js list --all --json --root <main>' (legacy file board; empty there) while ADR 0001 rows live on the shared board service, so buildBoardResolveAction returns {action:'none', reason:'no open row tracks this signature'}. Consequence: the heal marker row never closes/archives; it had to be closed via scripts/qa/heal-store.js updateItem plus a manual board archive. Repro data: F-398 archived 2026-12-12, note 'resolved: doctor readiness green 2026-12-12T05:03Z'. | ? |
| F-161 | P2 | ? | [heal:gate:473ac57b] [gate] gate process failed (product/T1) | heal-gate-473ac57b · product/T1 · repro in ledger | ? |
| F-162 | P2 | ? | [heal:gate:9a05674a] [gate] gate process failed (product/T1) | heal-gate-9a05674a · product/T1 · repro in ledger | ? |
| F-171 | P2 | ? | [heal:gate:db48c324] [gate] gate process failed (product/T1) | heal-gate-db48c324 · product/T1 · repro in ledger | ? |
| F-174 | P2 | ? | [heal:gate:6b67e2a7] [gate] gate process failed (product/T1) | heal-gate-6b67e2a7 · product/T1 · repro in ledger | ? |
| F-179 | P2 | ? | [feedback:ci:8572b506] [ci] CI failed @ 0336558 (product/low) | fb-ci-8572b506 · product/low · auto-fix · https://github.com/dombaras/agent-harness/actions/runs/49155898354 | ? |
| F-182 | P2 | ? | [feedback:ci:bd678ec1] [ci] CI failed @ 49ed1ef (product/low) | fb-ci-bd678ec1 · product/low · auto-fix · https://github.com/dombaras/agent-harness/actions/runs/49393694408 | ? |
| F-189 | P2 | console-loop | Dev loop console: Restart service handoff outside agent-board.service cgroup so rebuild restarts the console instead of leaving it down | ? | ? |

_Rows: `| F-001 | P3 | epic-key | short desc; open questions with \`?\` | pointer | ? |`_

## Frozen

Parked, not deleted. Reopen only when the stated condition recurs.

| ID | Epic | Task | Why frozen / reopen when |
|---|---|---|---|
| F-037 | ? | checkpoint resume/read resolve feature IDs case-insensitively (F-036.md exists but --feature f-036 reports no handoff on a case-sensitive FS; orient matches case-insensitively) | Absorbed into F-046 (the full /resume fix includes this narrower case-insensitive handoff lookup; F-046 also covers the write-duplication, single-root lookup, re-root step, and brief gating). — reopen when Reopen if F-046 is dropped or split and the case-only fix is still needed. |

_Rows: `| F-002 | epic-key | short desc | why + reopen condition (required) |`_

## Archive (shipped · done)

| ID | Epic | Task | Closed |
|---|---|---|---|
| F-001 | ? | Port LibraryOS's project-proven check-flows.js upstream: forwarded *TestID resolves at runtime; runFlow file: includes validated recursively | shipped 0.3.8 — 5d07aec, CI green (03f3013) |
| F-002 | ? | update: absorb or report pre-existing target modifications to harness-owned files whose content already matches the release (currently left uncommitted AND recorded in .harness.json, so the drift becomes invisible) | shipped |
| F-004 | ? | fix the completion pipeline: publishBoard aborts on the gitignored tracked `.agents/memory/owned-files.md` (git add without -f), backlog.js masks every publish failure as 'remote unreachable', worktree-prune treats finished sessions' pointers as live, and test:docs/test:backlog are not wired into CI | shipped |
| F-003 | ? | green the local process gates on main: test:docs flags a `...` link inside inline code (docs/opencode-v2-migration.md:245 `]({...}, ...)`) and a missing CHANGELOG entry for b68e1bc (fix(harness): commit root worktree-hygiene scripts); test:backlog flags templates/BACKLOG.md as a stray board (the template scaffold shipped to targets). Decide per item: teach the checker to ignore code spans / exempt templates, or fix the content. | subsumed by F-004 (landed 894bc3b): docs/backlog gate findings fixed + gates green |
| F-007 | ? | board: archive from a linked worktree must route an inherited OPEN row to main, never the worktree's snapshot | shipped |
| F-008 | ? | board sync: a behind-only fast-forward must proceed past unrelated tracked dirt; drop the accidentally tracked node_modules symlink | shipped 0.3.12 — 7049179, CI green: behind-only converge fast-forwards past unrelated tracked dirt; dropped the accidentally tracked node_modules symlink |
| F-009 | ? | Auto-deploy the harness to LibraryOS on every green CI run on main (deploy key + workflow) and fast-forward the local LibraryOS clone | shipped |
| F-010 | ? | Auto-tag version bumps on green main CI and dispatch the npm Release workflow (trusted publishing) | shipped |
| F-011 | ? | Pin the Release workflow to npm 11 (or move the upgrade after test:pack): npm@latest 12.x breaks test:pack with an empty `npm pack --json` array, failing auto-releases before publish | shipped |
| F-012 | ? | Harness version badge in the opencode TUI: ship a template TUI plugin (templates/.opencode/plugins/harness-version/) that renders the deployed `.harness.json` version in the home footer + session prompt footer status slots (beside opencode's own version / the model indicator), only in harness-provisioned repos. | shipped |
| F-005 | ? | Enable OpenCode V2 todowrite end-to-end: ship `experimental.todo: true` in `templates/opencode.json`; deep-merge `experimental` in `mergeOpencodeJson` so a project's other experimental keys survive; tighten the todo guard (require a `todowrite` update after every completed step, exactly ONE `in_progress`, suppress nudges when the flag is off); add `test:opencode-compat` (V2 version + config + deprecated-V1-key + plugin-hook check) wired into gates/doctor/update. | shipped |
| F-006 | ? | OpenCode V2 compatibility scan: audit every harness surface (plugin hooks/API, config keys, built-in tool names, CLI commands, store/telemetry, permissions/policies, MCP, skills/commands, worktrees, child-session behavior) against the OpenCode V2 docs + installed binary; produce a gap report and file each gap as a row. The `todowrite` miss is a known symptom. | shipped |
| F-013 | ? | Adopt managed `policies` hard-denies for credential paths and MCP gating: OpenCode 2.3.2 ships a real top-level `policies` key (hard allow/deny over provider.use/tool.use/mcp.use/skill.use/plugin.use/websearch.use); the harness still relies on overridable `permissions`, so a project allow can shadow a harness credential/MCP deny. | shipped 0.4.0 — 5e597ee, CI green (run 44923107044); 3204fbb landed CI-red and was fixed forward |
| F-018 | ? | Make the always-loaded AGENTS.md budget a pre-landing gate: wire test:prefix into ship/pre-push, give the file deliberate headroom, and document the trim-or-ask escalation path | shipped |
| F-014 | ? | Align guard/session tool classifiers with the OpenCode 2.3.2 built-in tool set (`todo`, `skill`, `question`, `webfetch`, `websearch`, `patch`, `artifact`, `automation`, `image-generate`): `EXEMPT_TOOLS` has `todowrite` but not `todo`, `MATERIAL_TOOLS` has no `skill`/`artifact`. Verify effective tool names first, then update classifiers + the drift-guard test. | shipped |
| F-015 | ? | Decide worktree alignment with OpenCode 2.3.2 native support: `worktree.directory` config, `ctx.worktree` (transform/add/list/create/remove), and `opencode run --worktree [=name]` now exist while the harness shells out to `git worktree` under `../.worktrees/<repo>/<id>`. Adopt the native surface or document the deliberate divergence. | shipped |
| F-022 | ? | agent-harness update fails closed on an unmodified previous-release AGENTS.md once next dev appends its block (blocks 0.4.1+ deploy to LibraryOS) | shipped |
| F-019 | ? | Session-end guard: an untracked `.agents/handoffs/*.md` in a project's shared main checkout is silently orphaned — `finalize` stages only the current feature's handoff and refuses every other one, while main-checkout commits are guard-blocked. Add a gate (or a handoff sync into the landing worktree) so no session handoff can be left behind unnoticed. | shipped |
| F-021 | ? | Migrate or retire a session's `.serve/sessions/<id>.json` lease when `session_move` relocates the session to the main checkout: the lease file stays inside the old worktree, `liveLeases(main)` surfaces it, and `worktree-prune` then reports every merged worktree as 'this session is rooted in it' and refuses to prune (observed for f-014/f-015/f-018 after moving F-015 to main). | shipped |
| F-020 | ? | Fix `archive` worktree cleanup when the board write runs from inside the feature worktree: cleanupWorktree resolves the recorded worktree path against the worktree root instead of the main checkout, so `git worktree remove` targets `<worktree>/../.worktrees/...` and fails, leaving the shipped worktree behind with a misleading fatal. | shipped |
| F-023 | ? | Session-start harness update check: compare the deployed `.harness.json` version to npm `dist-tags.latest` and suggest `npx opencode-agent-harness@latest update` (like opencode's "Update available"). Must be a cached (24h TTL) detached probe, not a blocking `npm view`; show once per new version in `orient --brief`, the TUI harness badge (v0.4.4 ↑0.5.0), and `doctor`; extend the global `harness-freshness` plugin so a stale project still sees it; stay silent offline and when the local checkout is ahead of npm. | shipped |
| F-024 | ? | Persona dispatch activation: make delegation legible, cheap and reliable — persona decision contracts, a prefilled dispatch_persona wrapper with preflight, persona economics in orient, risk-tiered dispatch policy, derived dispatch log, dispatch health probe | shipped |
| F-026 | ? | worktree-prune --self cannot identify the caller under OpenCode V2: tool bash runs under the pty helper, so the opencode server pid (which owns every session lease) is NOT a process ancestor, and all sessions share that pid. Result: finalize/ship reports 'worktree left in place' and every merged, clean feature worktree survives (f-023/f-024), forcing manual housekeeping each session. | shipped |
| F-027 | ? | Harness TUI version badge must append a restart marker when the global harness-freshness verdict is restart-needed (deployed .harness.json is current but the running opencode server predates the last write), so the footer never implies the loaded server-side harness is already active. | shipped |
| F-025 | ? | Persona dispatch activation, remaining slices S2-S6: dispatch_persona plugin tool (create child with parentID+agent+location, preflight model/write-scope/tree), persona economics in orient, risk-tiered dispatch policy (T0-T3 classifier), derived dispatch log in finalize, dispatch health probe + persona-hint interception. S1 (decision contracts + drift guard) shipped in 0.4.8. | shipped |
| F-028 | ? | Make finalize, update and deploy session-scoped: finalize aborts before staging when a shared checkout holds another live session's WIP (replace blanket add -u/untracked sweep with an ownership/tail allowlist), governance checks only handoffs in the push (untracked foreign drafts warn, never fail), and harness auto-deploy stops being a concurrent writer on LibraryOS main (publish-only or quiescence-gated). | shipped |
| F-029 | ? | Make /resume <id> orient on the named feature: forward $ARGUMENTS to orient --feature, treat an explicit id as authoritative over a board In-progress row, prefer the checkout (directory/branch) over the board in inference, and label a board-inferred feature as overridable in the full/brief output. | shipped |
| F-030 | ? | Session-start harness freshness: on every new and cleared/compacted session, apply a pending harness update (local checkout or registry) when the tree is safe, and require a restart; never mutate an unsafe tree. | shipped |
| F-031 | ? | Reconcile the harness self-deploy: root scripts/orient.js diverges from templates/scripts/orient.js, so `agent-harness update .` fails closed on drift, .harness.json stays at 0.4.9, and the installed harness-freshness plugin blocks every new session in the harness checkout. | shipped 2026-11-24 — root scripts/orient.js reconciled to templates/ (0 root-only lines); `agent-harness update .` deployed (4 created, 3 overwritten, 1 adopted), .harness.json 0.4.9 -> 0.4.13, commit 6583d6c pushed; doctor: deployed v0.4.13, dispatch plugin present, update dry-run clean |
| F-032 | ? | 0.4.14: always-fresh harness update probe — re-check registry on new/cleared/compacted sessions and render the badge from live files | shipped |
| F-033 | ? | Release 0.4.15: document the package.json bump rule in the gate reference (auto-update propagation probe) | shipped |
| F-034 | ? | harness-freshness resolves the project tree from the top-level event.location (opencode 2.4 moved it out of event.data): a LibraryOS session showed no 0.4.15 update because the plugin fell back to the server cwd ($HOME) and skipped every project. Prefer event.location.directory, then data.location, then ctx.location; pin the order with a drift guard. | shipped |
| F-035 | ? | harness-freshness: a restart-needed verdict written before an opencode service restart outlives it — the badge keeps showing ↻restart and the snippet stays stale because existing sessions never re-trigger session.created. Re-evaluate on session activity (context hook, once per session) so a post-restart message clears the verdict; also change the notice wording to 'opencode service restart' (not 'restart opencode'), which sent the user to the TUI twice. | shipped |
| F-036 | ? | Fix the false 'restart needed' harness block: classify a post-start harness write by what it touched (metadata-only = current) and make a real restart-pending notice advisory; also drop/re-collect a stale context-guard orient brief when HEAD/version moves under it | shipped |
| F-038 | ? | stale harness restart badge: .serve/harness-freshness.json from a dead process survives the service restart (publicvirtuallibrary verdict=restart-needed have=0.4.17 @12:33Z while .harness.json=0.4.18 @13:01Z); badge renders fresh 0.4.18 + stale ↻restart forever. Add verdict provenance (process/deploy id), ignore a verdict whose have != current version or older than the deploy, re-invalidate at process start, and resolve the badge directory per render. | shipped |
| F-040 | inquiry-capability | Inquiry loop: gated diagnosis + independent falsification + outcome verification | shipped |
| F-042 | ? | harness self-update/version badge stuck after 0.5.0: templates/docs/gates.md is missing the test:diagnosis section that landed only in the deployed docs/gates.md, so update fails closed as a local hand-edit in the harness repo and neither its badge nor LibraryOS can reach 0.5.x; port the section into the template and release 0.5.1 | pending |
| F-043 | ? | harness version badge/orient must show the loaded build vs the deployed build when a service restart is pending: badge currently prints only .harness.json (deploy), so it advertises a version the running service does not use | shipped |
| F-044 | ? | Harness auto-update failure is invisible: LibraryOS left on 0.5.1 with a blocked freshness verdict, the footer badge renders nothing for `blocked`, and the project update probe reports npm 0.5.1 as latest so even the ↑ arrow never appears while the local checkout is ahead. | shipped |
| F-045 | ? | Harness auto-update visibility, part 2: a successful update leaves the footer on the pre-update build because the freshness writer records `refreshed` (terminal) while the badge renders only `restart-needed`; a `blocked` verdict is discarded once its writer pid dies; and a project still on the old harness cannot render `blocked` because that badge code ships inside the blocked update. Fix: write restart-needed after a successful apply, keep blocked independent of writer liveness, have the global plugin write the project probe cache, add a refresh-only startup sweep, race/EOL hardening, and a doctor that tells the whole truth. | shipped |
| F-039 | ? | stale restart badge still shown after a service restart: the freshness plugin never evaluates a project tree without a session event that carries its directory (startup writes no verdict; an unresolvable first event burns the session's once-only check), so a dead process's restart-needed file survives; the project's own badge/TUI also still runs the pre-fix build | 0.5.5: newest live process owns the verdict; /proc pid identity; older live writer cannot pin; a newer client ignores a foreign restart verdict; V2 advice = opencode service restart |
| F-047 | ? | freshness tests must not pollute the real project registry; sweep-discovered updates render as pending, not blocked | resolved |
| F-048 | ? | freshness applier must re-evaluate a live session after a bounded window so a mid-session harness release applies without a restart | shipped |
| F-049 | ? | freshness test spawn must isolate XDG_STATE_HOME so it never writes the real project registry | shipped |
| F-046 | ? | Make /resume deterministic in one pass: (1) one shared case/separator-insensitive feature resolver (board row -> existing handoff stem -> worktree dir/branch) used by checkpoint/orient/finalize/backlog, so --feature f-045 finds F-045.md and a lowercase write can never create a second handoff; (2) resume searches feature worktree + current root + main, returns canonical id and absolute path, and suggests near-miss ids; (3) /resume moves the session with tools.opencode.session.move (delete every mention of the nonexistent session_move) BEFORE reading the checkpoint, then re-orients to confirm the root; (4) orient brief with rootMismatch or a board-inferred feature prints the exact move call and never says 'Proceed from the checkpoint/next'; (5) tests: lowercase resume, lowercase write keeps one file, handoff-only-in-main, finalize lowercase, brief gating, command uses the real tool name. Supersedes F-037. | shipped |
| F-051 | ? | Auto clear-resume when a feature session reaches its context limit: detect the request-context ceiling, write the deterministic checkpoint, start a fresh bounded context seeded from that checkpoint, and continue the feature without a manual /resume. | shipped |
| F-052 | ? | Auto clear-resume in the TUI: a TUI-side plugin that, when a feature-worktree session crosses the context ceiling and its checkpoint advanced, opens and focuses a fresh session seeded from the checkpoint (no manual /resume), reusing the runner's freshness/progress gates and reset cap. | shipped |
| F-053 | ? | Require committed deployed plugin copies: the context-resume source-contract test read the working tree, so a locally deployed but uncommitted copy masked b513264's CI failure (ENOENT in a clean checkout) | shipped |
| F-054 | ? | TUI plugin context-resume fails to load on OpenCode 2.4.2: ESM plugin graph named-imports from CJS scripts/qa/run-loop.js (export 'DEFAULT_MAX_CONTEXT_RESETS' not found) | shipped |
| F-056 | ? | Resume discovery loses the checkpoint when the board row declares a slug handoff or several rows are In progress — resolver must honor the Handoff cell, and orient/checkpoint_resume must list resumable checkpoints instead of `none` | shipped |
| F-058 | context-economy | Bound resume/checkpoint reads: honor the board Handoff slug (F-056) and make orient/checkpoint_resume return a <=3 KB excerpt (phase + next + headings) instead of `none` or the whole file | shipped |
| F-057 | context-economy | Nested `.agents/AGENTS.md` is auto-injected (28 KB) whenever any `.agents/**` file is read — rename the rulebook to `.agents/rulebook.md` (keep a small shim) so reading handoffs/reviews does not pull the whole rulebook into context | shipped |
| F-061 | context-economy | Auto-resume a feature across context bounds from the main checkout: when a checkpointed session is cleared and the fresh session lands on main, detect the recent checkpoint and automatically open a fresh context seeded from it (extend the context-resume plugin; keep the linked-worktree path unchanged, one-shot, reset-capped, ambiguous/multi-session safe). | shipped |
| F-060 | context-economy | Audit the fixed session-start prefix: first F-372 request was 11,394 tokens before any user work (system + tool schemas + 15.3 KB instructions); measure the tool-schema vs AGENTS.md share and trim or lazy-load it | shipped 4b8c619 (audit:prefix + AGENTS.md trim); CI green |
| F-062 | context-economy | Session-start brief should carry the board rows it already reads: per-row title + handoff/worktree pointer (and the active feature's title) so a cleared session needs zero discovery calls to find a named feature | shipped |
| F-059 | context-economy | Progressive disclosure for large state docs: add a markdown outline/headings mode and an oversized-read guard for `.agents/**` so review registers are read by section, not whole | shipped |
| F-063 | context-economy | Session-start brief should name the active feature's doc chain (intent/scope/plan/tests present vs missing, or none) so a cleared session does not glob/hunt for feature docs after orient | shipped |
| F-064 | ? | TUI auto clear-resume did not fire on context fill: stale ESM dep (run-loop.js) kept the context-resume TUI plugin unloaded; linked-worktree markers also resume only with checkpoint progress and only in the TUI's current location | shipped |
| F-065 | ? | Harness update visibility must survive a TUI-only restart: (1) the footer badge drops ↻restart when the TUI process reloaded after the deploy, even though the shared service still runs the old build; (2) the global freshness plugin's 24h npm cache can publish a stale `latest`; (3) the startup sweep can overwrite another process's restart-needed verdict with `current`; (4) the update notice is async/one-shot and can miss the turn that triggered the update. Add regression coverage for the badge/service split, cross-process verdict ownership, and a fresh npm probe; make the notice deliverable on the triggering turn. | investigation-complete |
| F-066 | ? | Auto clear-resume must arm at the checkpoint band: write .agents/context-resume.json when a primary session reaches checkpoint (120K), not only intervene (160K), so a session that stops at the checkpoint boundary is resumed automatically instead of stalling. | verification-complete |
| F-067 | ? | Always write a checkpoint before a session stops (observed succeeded/failed/interrupted/phase-exit; heartbeat for hard kills) and auto-resume every non-purely-technical stop. Exclude only infrastructure/environment failures: network/DNS/TLS/timeout, provider 5xx/429/overloaded, auth, OOM/kill/ENOSPC, process crash, power/machine loss; plus funds/quota (hard pause) and user interrupts (manual). Fallback checkpoint must preserve prior state, refresh files_changed, mark auto:true, never overwrite a newer model checkpoint. | checkpoint |
| F-050 | ? | Close the agentic SDLC loop: ingest CI/nightly/UAT/deploy failures, dedupe + classify, run bounded diagnose→fix→verify attempts, escalate with evidence, and record loop metrics/lessons. | deferred (phase 2 complete/committed at 3b840b1; phases 3-4 remain) |
| F-070 | ? | fix(context-resume): never duplicate an auto-resume — ignore subagent idles, add a live-sibling worktree lease gate, and pin the harness default model for the fresh session | shipped |
| F-071 | ? | fix(context-resume): release a session's lease on every OBSERVED execution stop. The guard only clears leases on session.deleted, but V2 ends a run with session.execution.succeeded/failed/interrupted; the finished session's lease keeps the server pid + a fresh heartbeat for up to 4h. That stale 'live' lease makes writeMainContextResume skip the marker ('another live session shares the main checkout') and makes the TUI's per-worktree gate refuse the resume — the F-068 restart failed exactly this way after a session finished 7 minutes earlier. | shipped |
| F-072 | ? | chore(release): bump harness to 0.6.2 so the F-071 lease-release fix is a versioned build | shipped |
| F-068 | parallel-orchestration | Add a resource-aware parallel feature orchestrator: deterministic control plane (queue, admission, leases, single lander) over LLM workers. Workers commit+enqueue in isolated worktrees; one lander rebases/gates/FF-pushes/waits CI/deploys; admission from capacity-lib RAM/swap/PSI + heavy lock; conflict control via owned files/contracts/trial merge; rollout Phase 1 detached landing -> Phase 2 scout -> Phase 3 two builders. | shipped |
| F-041 | ? | Prune the feature worktree automatically at task completion: after finalize archives the landed row and CI is green, remove the shipped worktree (or schedule worktree-prune) instead of printing "feature worktree left in place — clean up when this session ends". Never prune an unmerged or dirty worktree, or the session's own checkout; report what was kept and why. | superseded by F-026 (0.4.9): ship self-prunes the landed worktree after CI green; verified 2026-11-27 — tests/agent-harness.test.js 5/5 (worktree-prune --self x4 + ship drift guard), f-040 worktree already gone |
| F-074 | ? | Harden the harness version-bump guard (count untracked files, base the check on origin/main) and stop the test-suite temp-dir leak with a scoped TMPDIR runner | shipped |
| F-075 | ? | Sync templates/docs/gates.md with the deployed test:feedback gate section and ship it as 0.6.4 | shipped |
| F-076 | ? | Harness self-healing loop: a resident monitor across deployed repos + this repo that tracks harness KPIs/SLOs, detects regressions and harness drift, and runs a bounded diagnose→plan→fix→test→land→verify loop with error budgets, risk tiers, canary/rollback, and a continuous eval-driven improvement cycle. | Phase 0 (observe) shipped: heal status/kpi/report/run/pause/resume, KPI ledger + HHI, kill switch, pure T0–T3 decision core, 9 tests green. Phases 1–5 tracked as F-077. |
| F-077 | ? | F-076 Phases 1–5 — self-healing loop: resident detect & route (watch), bounded T0/T1 repair with audit + breaker, deployed-repo observe/drift repair + opt-in fleet telemetry, eval-backed improvement proposals, fleet governance. Phase 0 (observe: status/kpi/report/run/pause/resume) shipped. | shipped (phase 1) |
| F-078 | ? | F-076 Phases 2–5 — bounded T0/T1 repair with audit + breaker, deployed-repo observe/drift repair + opt-in fleet telemetry, eval-backed improvement proposals, fleet governance. Phase 1 (watch: detect, dedupe, route, one board row) shipped as F-077. | shipped |
| F-083 | ? | v0.7.0 Antigravity CLI coexistence (Phase 0 + Phase 1): lease-lib explicit PID, agy-settings-merge default model + permissions, native .agents/skills.json + .agents/plugins/agent-harness plugin/hooks/rules, backlog worktree --agent agy --model, install-global/doctor/dogfood integration, and agy-coexistence test suite. | shipped v0.7.0 Antigravity CLI coexistence (Phase 0 + Phase 1) |
| F-084 | ? | v0.7.1 Antigravity CLI full behavioral parity with OpenCode: global agy freshness auto-updater, persistent statusLine harness version badge, agy-guard parity (branch-switch, capacity, state-doc pre-read, fallback checkpoint on Stop, session-start sync/prune/update probe, shell hygiene + guard-events.jsonl), and agent-harness run --agent agy. | shipped v0.7.1 Antigravity CLI full behavioral parity with OpenCode |
| F-085 | ? | agy 0.7.2 regression fix — terminal sandbox deny globs, PreToolUse allow contract, freshness notice cleanup | shipped |
| F-086 | ? | Optimize Antigravity CLI and OpenCode Go model routing policy from telemetry audit: migrate deprecated gemini-pro-orchestrator-neon slug to Orchestrator (Neon), remove Nov 30 EOL gemini-3.8-flash alias, add Claude pool aliases, upgrade content tier + qa-runner to opencode-go/gpt-6-luna, cap runaway general subagent, raise saturated engineer/planner step caps, and refresh models.allowlist.txt. | shipped |
| F-087 | ? | v0.7.4 Antigravity CLI statusLine chaining: statusline.js --wrap forwards stdin to existing custom statusline and appends harness badge, install-global wraps custom statusLine idempotently, and doctor audits wrapped vs unwrapped custom statusLine. | shipped |
| F-088 | unified-runtime | Unified runtime Phase 1 (agy hook stability & dialect hygiene): fix freshness.js SessionStart proto panic (strip metadata.user_markdown), move slow npm/update checks off synchronous hook path, and emit agy-native read_file(Path, StartLine, EndLine) hints in context-guard-core/agy-guard without altering OpenCode wording. | shipped |
| F-089 | unified-runtime | Unified runtime Phase 2 (enforced agy personas via run_workflow): ship templates/.agents/workflows/{persona_dispatch.py,feature_pipeline.py} with dispatch-persona.js preflight and JSON-schema finish outputs, enforce persona path-glob write ACLs and parent/child lease handling in agy-guard.js, and keep OpenCode's 16 .opencode/agents/*.md untouched with zero cross-CLI prefix bytes. | shipped |
| F-082 | ? | Auto-resume at the turn-band checkpoint: arm the context-resume marker when the soft turn budget (60) fires, and carry the exact handoff file (batch handoffs like F-373-390) in the marker so the TUI/runner seeds from it instead of a shipped per-feature handoff. | shipped |
| F-090 | unified-runtime | Unified runtime Phase 3 (cross-CLI telemetry & model optimization): add scripts/qa/agy-store-lib.js reading ~/.gemini/antigravity-cli/{conversation_summaries.db,brain/*/transcript.jsonl} and unify provider-stats.js, session-recon.js, report.js, and kpi-lib.js across OpenCode and agy (--runtime opencode/agy/all) including Orchestrator (Neon) and persona efficiency metrics. | shipped |
| F-091 | unified-runtime | Unified runtime Phase 4 (agy runtime governance & bounded-context auto-resume): add PreToolUse overwrite worktree reroot, PostToolUse/PreInvocation loop/no-state/turn-band tracking writing .agents/context-resume.json (aligned with F-082), bounded Stop-hook inner verification continuation, and stream-json parsing in agent-harness run --agent agy. | shipped |
| F-080 | ? | Self-healing loop closure — make every watched source real: write the gates ledger and doctor artifact, install the nightly timer, schedule heal run+watch per repo (agent-harness + LibraryOS), implement or explicitly drop the declared sources (ci/uat/session), and prove one real red -> one deduped routed item end-to-end so 'healthy' is never vacuous. | shipped |
| F-093 | unified-runtime | Optimize agy token usage: fix Context Guard band re-injection oscillation and add agy /compact guidance, then tune agy default model and persona routing | shipped |
| F-069 | ? | F-050 Phase 4 — learn & measure: curated reviewed playbook, lesson capture tied to a regression test, eval fixtures that fail on a triage regression, and bounded loop health in orient/doctor | shipped |
| F-092 | unified-runtime | Unified runtime Phase 5 (dual-runtime self-healing & parallel delivery): make heal-act.js T1 repair dispatch runtime-pluggable (--agent opencode/agy/auto with agy -p --json-schema and explicit quota failover), integrate orchestrator-lib.js (F-073) with agy /swarm & run_workflow workers under capacity-lib.js, and prove a live red-to-green E2E drill on both CLIs. | shipped |
| F-073 | parallel-orchestration | Parallel orchestrator Phases 2-4: read-only scout parallelism, second builder on disjoint contracts (trial merge + schema lock), adaptive AIMD admission, coalesced UAT deploy, orchestrate report + 5-feature pilot | shipped |
| F-094 | ? | Finalize/check-diagnosis bug: check-diagnosis --feature <id> exits 2 when the feature has no .agents/features/<slug>/ directory (legacy/board-only features), so finalize refuses every such feature with 'incomplete diagnosis' even though nothing is declared diagnostic; it should warn and pass like a legacy no-meta feature (or finalize should skip the check when no feature dir exists). | shipped |
| F-095 | ? | [heal:gate:0e4ecc67] [gate] gate process failed (product/T1) | green evidence 2026-12-05: run-gates quick PASS 16:28Z (test:quick) + doctor-artifact ok drift=0 16:26Z |
| F-098 | ? | [heal:gate:9cf1c59e] [gate] gate process failed (product/T1) | green evidence 2026-12-05: run-gates quick PASS 16:28Z (test:quick) + doctor-artifact ok drift=0 16:26Z |
| F-097 | ? | [heal:doctor:e3244c69] [doctor] doctor readiness failed (product/T1) | green evidence 2026-12-05: run-gates quick PASS 16:28Z (test:quick) + doctor-artifact ok drift=0 16:26Z |
| F-101 | ? | [heal:doctor:8643cfa8] [doctor] doctor readiness failed (product/T1) | green evidence 2026-12-05: run-gates quick PASS 16:28Z (test:quick) + doctor-artifact ok drift=0 16:26Z |
| F-106 | ? | [heal:doctor:d69e8fc8] [doctor] doctor readiness failed (product/T1) | green evidence 2026-12-05: run-gates quick PASS 16:28Z (test:quick) + doctor-artifact ok drift=0 16:26Z |
| F-104 | ? | [feedback:nightly:456109be] [nightly] device-e2e device-e2e failed (infra/low) | green evidence 2026-12-05: bounded nightly PASS 15:35Z (device-e2e skipped: no flows/matrix.yaml, 0.8.11) |
| F-105 | ? | [heal:nightly:456109be] [nightly] device-e2e device-e2e failed (infra/T2) | green evidence 2026-12-05: bounded nightly PASS 15:35Z (device-e2e skipped: no flows/matrix.yaml, 0.8.11) |
| F-100 | ? | [feedback:ci:df2954bb] [ci] CI failed @ cb86c5e (product/low) | quarantined flake: CI run 47525510127 all 3 jobs green on rerun (owner main, expires 2026-12-19); hardening tracked as F-103 |
| F-099 | unified-runtime | Unified runtime Phase 5b — orchestrator agy workers (/swarm + run_workflow) under capacity-lib.js, dual scheduler (systemd nightly + agy schedule), and live dual-CLI (opencode+agy) red→green drill; reserves 0.9.0 and builds on the 5a dispatch contract. | shipped |
| F-108 | ? | T1 repair can weaken an in-place assertion and add a QA-plan waiver instead of fixing product code (F-099 live drill finding) | shipped |
| F-079 | ? | F-076 Phases 3-5 — deployed-repo observe/drift repair, continuous improvement (reviewed playbook promotion + lesson capture), and opt-in fleet telemetry/governance; Phase 2 (bounded T0/T1 repair) shipped as F-078 | shipped |
| F-109 | ? | [self-healing] schedule CI/UAT producer refresh so Phase 3 sources are observed, not blind | shipped |
| F-110 | ? | [finalize] stage untracked feature docs/QA plan/handoff before landing (git add -u drops them; worktree prune removes them) | shipped |
| F-111 | ? | [feedback:ci:da147b7b] [ci] CI failed @ 2873946 (product/low) | shipped |
| F-112 | ? | [heal:doctor:1139ee73] [doctor] harness drift: 3 file(s) (product/T0) | healed 2026-12-05: update repaired stale manifest (794a489, manifest-only); doctor drift 0; F-112 tests 3/3 |
| F-107 | ? | [feedback:ci:81f23b94] [ci] CI failed @ c97318c (product/low) | stale 2026-12-05: failing byte-identical worker/runtime tests pass on main; CI green @ 24540f4 |
| F-103 | ? | [feedback:ci:df2954bb] hardening flake hardening: CI failed @ cb86c5e (owner main, expires 2026-12-19) | shipped b010586 2026-12-06 — serve isAlive treats a vanished /proc entry as gone; CI green |
| F-113 | ? | [nightly:flow=static-unit] static-unit e2e failed | nightly-validated 2026-12-06 (.agents/qa-runs/nightly/2026-12-06T1953/report.json) |
| F-115 | ? | [heal:gate:a42c4c88] [gate] gate pre-push failed (product/T1) | shipped |
| F-116 | ? | [heal:gate:bdd0559f] [gate] gate pre-push failed (product/T1) | shipped |
| F-117 | ? | heal: a green nightly phase or doctor run must close older routed items (only phases that ran and passed; explicit ok:true / numeric drift:0); a skipped phase never resolves | shipped |
| F-114 | ? | [heal:nightly:00a0dd82] [nightly] static-unit static-unit failed (product/T1) | resolved: nightly:static-unit passed at 2026-12-06T18:14:39.412Z |
| F-118 | ? | heal: a resolved item must archive its tracked board row — a green rerun closes the store item but leaves the [heal:*] row open (F-114 still open after static-unit closed at 18:14Z); recurrence reopens the same row | shipped |
| F-120 | ? | [F-120] heal status must name the actual block reason (mode/tier/escalation), not the risk rationale | shipped |
| F-121 | ? | F-076 Phase 4 — heal improve: one eval-backed improvement proposal from the health report (candidate, counterfactual HHI delta, independent eval plan, human-gated promotion). No code/policy/threshold/version edits. | shipped |
| F-081 | ? | Postmortem — F-076/F-077/F-078 self-healing: green tests shipped a blind loop (no producer for 2 of 3 sources, no nightly scheduler, no KPI ingestion, declared sources unimplemented). Analyze the SDLC/planning/persona/QA failure and land corrective gates (producer contract test, E2E red->routed item, 'unobserved != healthy'). | shipped |
| F-055 | ? | Extend the TUI ESM-only graph guard to every plugin TUI entry (harness-version/tui.tsx too), not just context-resume | shipped |
| F-016 | ? | Document the 2.3.2 CLI/config additions the harness docs miss: `opencode plugin` (list/add/check/update/remove), `opencode stats` (--tools/--cost/--json), the top-level `plugins` config key, and the MCP server `protocol` field. | shipped |
| F-017 | ? | Cross-check agent-report/store-lib against `opencode stats --json` as an independent oracle: the CLI now emits per-tool reliability + cost/token stats, so a parity assertion would catch store-shape drift the direct-DB reader silently misses. | shipped |
| F-122 | ? | [feedback:ci:016f512e] [ci] CI failed @ 23c6470 (product/low) | feedback fb-ci-016f512e resolved 2026-12-07: CI green on 47fe5e6; the 23c6470 failure was the store-oracle template gap fixed by 590c193 |
| F-124 | ? | heal: resolve a nightly device-e2e signal when the mobile tier is absent — `heal status` permanently reports a T2 device-e2e failure (adb ENOENT, 2026-12-05) although nightly now skips the phase as `mobile-e2e tier not present`; `nightlyResolutions` ignores skipped phases and `resolveItems` only closes on a 'passed' reason. | shipped |
| F-125 | parallel-orchestration | orchestrator board parsing + admission wiring | shipped |
| F-126 | ? | Harness corrective actions from the LibraryOS stale-checkout postmortem: orient ahead/behind freshness, durable landed-unconverged state, stale freshness-notice invalidation, redundant BACKLOG.md clearing, update-diagnostic regression | shipped |
| F-127 | ? | board-sync convergeCanonical clears BACKLOG.md with `git checkout --` before rewriting the reconciled board it already holds in memory; make the clear conditional (or skip it when rec.board is written unconditionally) so an interrupted or failed fast-forward can never drop local board rows (W1, LibraryOS stale-checkout postmortem) | shipped |
| F-128 | ? | Diagnose the update-diagnostic regression: the deploy-path test is red while the equivalent raw git sequence passes; reproduce through the agent-harness update/deploy wrapper, identify whether it is a wrapper bug or a fixture artifact, then ship the guard with a red->green oracle (W4, LibraryOS stale-checkout postmortem) | shipped |
| F-123 | ? | [heal:doctor:2c01ad9a] [doctor] harness drift: 2 file(s) (product/T0) | resolved: drift passed at 2026-12-08T23:09:30.839Z |
| F-129 | ? | harness-freshness: apply a behind checkout at per-location setup and keep the sweep activation-aware (LibraryOS 0.9.15 stuck on update pending) | shipped |
| F-131 | unified-runtime | orchestrator: take a board item end-to-end (intake -> product design -> technical design -> dev -> QA -> UAT deploy), auto-satisfying enqueue prerequisites | shipped |
| F-133 | parallel-orchestration | Factory view: track and visualize the autonomous dev pipeline end-to-end. Render the orchestrator journal (design -> implement -> verify -> land -> deploy) as a live board: per-feature stage, queue/admission, active workers, lander lease, pauses, phase timings, retries/failures, capacity; surface throughput, cycle time and cost. Product framing: the harness is an agentic software dev factory, so the view shows work moving through stations, not raw JSON. | shipped |
| F-134 | ? | fix(harness): auto-move the session into the created feature worktree after backlog_worktree | shipped |
| F-135 | ? | Separate repo ownership: move the harness-owned development console (superadmin Development/Testing/Agent-loop UI, readers, APIs, feature docs, history) from LibraryOS into agent-harness; keep product superadmin (users/communities/dashboard) in LibraryOS | shipped |
| F-136 | ? | Port the imported development-console React UI from services/board/console-src into services/board/src/app: board queue/take/archive/freeze dialogs, testing layer cards, agent-loop controls. The token-gated shell at /console and the reader APIs under /api/console/* already shipped in F-135. | shipped |
| F-138 | console-loop | Console: feed board rows into the factory Intake station (port the CLI factory-view intake into agent-loop-factory) | shipped |
| F-139 | console-loop | Console: Take into factory action that delegates to orchestrator take, then refreshes the snapshot | shipped in d6f0b27 (F-138 landing) |
| F-140 | console-loop | Console: actionable attention + queue controls (approve/retry/release) replacing CLI text | shipped in d6f0b27 (F-138 landing) |
| F-141 | console-loop | Console: surface orchestrator enabled/runner/next-pick reason; disable controls when OFF; add dry-run preview | shipped in d6f0b27 (F-138 landing) |
| F-142 | console-loop | Console: unify board-kind + factory-state vocabulary and cross-link row ↔ job | shipped in d6f0b27 (F-138 landing) |
| F-143 | console-loop | Console: autonomy budget/cost card and spend guard | shipped in d6f0b27 (F-138 landing) |
| F-144 | ? | [feedback:ci:928bc8ec] [ci] CI failed @ d6f0b27 (product/low) | flaky probe-cache assertion; CI rerun attempt 2 green on d6f0b27; feedback fb-ci-928bc8ec quarantined, hardening tracked in F-145 |
| F-146 | console-loop | Console local telemetry: let the harness-owned /console read the checkout's .agents/.serve artifacts when served by `next start` — `BOARD_CONSOLE_LOCAL=1` opt-in in the agent-loop/testing-health readers, Vercel still degrades; unit tests cover production+flag and the deployed/VERCEL guards; board-service.sh writes the flag | shipped |
| F-147 | ? | finalize leaves the primary checkout on the landed feature branch; close out by restoring the base checkout and gating it | shipped |
| F-148 | ? | board publish: a board-only push must skip the project pre-push code battery, so a red dev-tree gate cannot strand board rows as unpublished local commits | shipped |
| F-149 | ? | console agent-loop: hide local-only loop/queue status when local artifacts are unavailable (F-138 tail) | shipped |
| F-150 | ? | worktree + tail-doc hygiene: detect unregistered worktree dirs that git no longer lists (partial/interrupted removal), and stop orphaning feature-prefixed handoffs/reviews in finalize (exact-stem tail match; reviews not scanned) | in_progress |
| F-152 | ? | Release 0.9.18 and make the harness version-bump guard run on the landing path (finalize/test:integrate), so bin/templates changes can no longer land without a new package version and npm/deploy trailing behind | shipped in 0.9.19 — guard landed 5d40534, fix-forward f7c9bac green, tag v0.9.19 + npm 0.9.19, Deploy UAT green |
| F-153 | ? | [feedback:ci:6a66780e] [ci] CI failed @ 5d40534 (product/low) | resolved fb-ci-6a66780e — fixture fix f7c9bac (CI green 3b2b370); 0.9.19 published 2026-12-11 |
| F-154 | console-loop | Agent loop intake: show Development-tab queued rows first; queued rows lead the available-for-factory list | queued-first agent-loop intake; services/board tests + tsc green |
| F-155 | parallel-orchestration | orchestrator take rejects its own intake docs: the clean-worktree check counts the feature docs + handoff take just wrote, so every take fails; the board is claimed before validation (row left In progress with no job) and the console shows only a generic refusal | shipped |
| F-159 | ? | --help | accidental add from a --help probe; not real work |
| F-158 | console-loop | Harness console one-click handoff: superadmin link lands authenticated on the agentic loop (ADR 0002 step 4) — board /console/handoff exchanges the project token for the HttpOnly board_token cookie, board-service.sh console-url/link/link-all, LibraryOS admin route | shipped — relative Location keeps the cookie on the caller's host (0.9.22, 7e62d9f) |
| F-157 | console-loop | Agent-loop take queues a design job but nothing starts the runner: the console has no run/auto-start trigger, so an eligible journal job sits queued until an operator runs `orchestrator run` in a terminal | shipped |
| F-119 | ? | [heal:gate:069f20d3] [gate] gate quick failed (product/T1) | resolved: gate:quick passed at 2026-12-12T06:05:08.300Z |
| F-163 | ? | Console Run loop badge reports Stopped while the bounded one-shot runner is live: the reader only looks for a long-lived .serve/*.pid, but the runner records .serve/orchestrator/runner.json and logs to runner.log | pending ci |
| F-164 | parallel-orchestration | [orchestrator] design→implement advance blocks on the design job's own uncommitted docs: pass ignore:job.owned to validateEnqueue | shipped |
| F-165 | parallel-orchestration | [orchestrator] `why` reports ready_to_land for a ready design job, but chooseLandJob only accepts implement/verify/land — make the message phase-aware | shipped |
| F-166 | ? | [heal:gate:505e6f88] [gate] gate pre-push failed (product/T1) | resolved: gate:pre-push passed at 2026-12-12T08:27:36.861Z |
| F-167 | ? | --task | superseded: title recorded as '--task' due to add-syntax error; re-added correctly |
| F-168 | ? | Redesign software factory UI: separate Dev loop and Heal loop tabs, pipeline rail, heal fix-item queue ready to enter dev loop | shipped |
| F-169 | ? | Fix broken software factory console from F-168: stale board service chunks (HTTP 500), rebuild command, and Dev/Heal view-model/UI bugs | completed |
| F-170 | ? | Enforce mechanical context capping in agy: hard token ceiling (PreToolUse wrap-up gate + PreInvocation terminate), hard-band mapping at intervene/cap, and Stop primary/subagent lease cleanup | shipped |
| F-172 | console-loop | --task | mistyped CLI flag; recreated cleanly |
| F-173 | console-loop | Redesign Software Factory console UI with separated Dev Loop & Heal Loop workspaces, deep job/artifact inspector, runner log viewer, capacity/locks panel, and Heal-to-Dev handoff tracking | shipped |
| F-175 | ? | Console UX v2 — one queue, one Dev factory: control-room layout for Dev loop and Self-heal producer view with stage-track run list, status header, needs-you inbox, and on-demand detail | shipped |
| F-177 | ? | Console dark mode: body inline color #111 / background #fafafa outranks console.css theme tokens, so inherited text renders black on dark navy surfaces (software factory console unreadable in dark mode) | shipped |
| F-178 | parallel-orchestration | Dev loop console: a live-but-stalled run, a terminal failed run, and an eligible queued row all read as 'active' — surface the blocking detail, the failure reason, and the in-place recovery action (start / retry / stop) | design captured; implementation pending |
| F-176 | ? | Board service: postbuild restarts the live console so a build cannot serve deleted chunk hashes | shipped |
| F-180 | console-loop | Dev loop header: add a Restart service control that rebuilds and restarts the board console so harness code updates take effect | shipped |
| F-181 | parallel-orchestration | Agent-loop robustness: verifier-driven bounded agent loop (F-398 postmortem). Replace spawn-and-check-exit-code worker flow: deterministic verifier is sole ready oracle (artifact content/placeholder/diff-scope/gate; agent JSON advisory), preflight worktree/branch/clean/lease/sync/harness-freshness + brief validation before take mutations, job brief/acceptance/owned/prior-artifacts/autonomy-policy in prompts, structured finish payload, bounded validator-driven repair loop (<=2 retries), outcome taxonomy incl. needs_input (failed+code metadata, operator answer/retry), environment auto-repair, policy violation revert/quarantine, cmdRun per-job continue + non-zero no-progress exit, runWorker return-contract fix, safe rebase/ff with SHA snapshot and baseSha re-derivation, updateJob brief enrichment, separate attempt traces + state version/corrupt handling, fix event-log rotation, align with autonomous-agent-upgrade (worker-adapter/SQLite, no second store). Full plan: /home/ronen/.opencode/plan/agent-loop-robustness.md; F-398 evidence: LibraryOS .serve/orchestrator/state.json job F-398:design + runner.log. | shipped |
| F-183 | ? | Context-guard finalization carve-out lets finalize sessions ignore the checkpoint/new-context cap: scope the carve-out, make OpenCode intervene/hard mechanical, and keep context-resume state safe across worktree prune/recreate. | shipped |
| F-184 | ? | --help | invalid accidental --help row; superseded by F-185 |
| F-185 | parallel-orchestration | F-181 v4-plan gap closure: wire runWorker through worker-adapter streaming (real opencode --standalone --format json --auto argv), write/pass WORKER_RESULT_SCHEMA production path, add JobBriefSchema/PreflightSchema + tighten StateSchema, consume shared artifact-verify-lib in check-qa-plan, and add vendor existence/parity/build-determinism checks to test:sources. | shipped |
| F-186 | ? | [feedback:ci:dcaf577b] [ci] CI failed @ 1385a00 (product/low) | shipped |
| F-187 | ? | --help | accidental probe row from add --help; no work; superseded by F-188 |
| F-188 | parallel-orchestration | Close remaining F-181 plan-v4 gaps from code audit @ 51d9fce (shared verifier, stall mtime, daemon abort/quota, pre-land conflict repair, preflight/lease, context pack, unattended env, routing, view, traces, print-timeout, brief, snapshot, untracked test audit, T2 scope) | shipped — landed on main as 866164c; CI green |

_Rows: `| F-003 | epic-key | short desc | shipped/done + date/commit |`_

## Not tracking (leave-in-place, no action)

_One prose note listing built-and-stable items deliberately left in place (no
investment, no removal). Omit the section if there is nothing to note._
