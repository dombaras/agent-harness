"use strict";

/* Context-guard core — pure, IO-free state machine backing the
 * `.opencode/plugins/context-guard.ts` plugin. Kept separate from the plugin so
 * every rule is unit-testable with `node:test` (threshold parsing, band
 * transitions, loop counting, byte-stable injected text, guard-event JSONL,
 * oversized state-doc read decisions).
 *
 * The plugin owns all IO (files, `stat`, opencode client); this module owns no
 * globals and mutates only the state object it is handed. Thresholds are never
 * hardcoded here as runtime truth: `parseThresholds` reads the project-owned
 * `.agents/memory/orchestration.md` and falls back to the documented defaults.
 *
 * `outline-lib.js` is the sibling pure module for heading outlines; the guard
 * re-exports its state-doc decision so the plugin has one import.
 */

const path = require("path");
const os = require("os");
const fsSync = require("fs");
const outlineLib = require("./outline-lib.js");

const DEFAULT_TURNS = Object.freeze({
  checkpoint_warning_turn: 50,
  soft_turn_budget: 60,
  compaction_target_turn: 60,
  new_context_preference_turn: 80,
  hard_safety_turn_limit: 100,
});

const DEFAULT_STUCK = Object.freeze({
  same_failure_turns: 3,
  identical_tool_calls: 3,
  no_state_change_turns: 4,
  // Startup grace (the 2026-10-16 field review): a session's first steps are
  // orientation (reads/greps/shell), so the no-state nudge fired at turn 5 in
  // 78/143 sessions before any code existed to change. Do not count a turn
  // toward `no_state_change_turns` until the session is past this many turns.
  no_state_grace_turns: 8,
  inspect_rearm_every: 10,
  gate_rerun_turns: 3,
});

const DEFAULT_REQUEST = Object.freeze({
  observe: 50000,
  warn: 80000,
  checkpoint: 120000,
  intervene: 160000,
});

/* Mechanical context-capping thresholds for Antigravity CLI (`agy`, F-170).
 * Stage 1 (`agy_wrap_up_tokens`) enters PreToolUse wrap-up mode; Stage 2
 * (`agy_hard_terminate_tokens` or > `agy_wrap_up_grace_turns` turns in wrap-up)
 * terminates PreInvocation cleanly before the 200K long-context cliff. */
const DEFAULT_AGY_CAP = Object.freeze({
  agy_wrap_up_tokens: 160000,
  agy_hard_terminate_tokens: 190000,
  agy_wrap_up_grace_turns: 4,
});

/* Todo-list discipline. opencode's right-hand panel is driven ONLY by the
 * built-in `todowrite` tool, so a session that never calls it shows no panel and
 * one that calls it once shows a stale list. The guard cannot write the panel
 * itself (the V2 plugin API exposes no todo store), so it nudges the two
 * mechanical gaps the model leaves:
 *   - `use_after_calls`: enough material tool calls have run that the work is
 *     clearly multi-step, yet no todo list has ever been written;
 *   - `stale_after_calls`: a list exists but N material calls have run since its
 *     last rewrite (the panel is behind the work).
 * Thresholds are material-call counts, not turns, so a long tool loop between
 * two model steps still triggers. */
const DEFAULT_TODO = Object.freeze({
  use_after_calls: 3,
  stale_after_calls: 2,
});

/* Band order is resolved by threshold VALUE (descending), not by a fixed list,
 * so a project can retune `orchestration.md` without breaking the guard:
 * `turnBand` returns the highest band the turn count has reached. */
const TURN_BANDS = [
  ["hard_safety_turn_limit", "hard"],
  ["new_context_preference_turn", "new-context"],
  ["compaction_target_turn", "checkpoint"],
  ["checkpoint_warning_turn", "warning"],
];

/* Severity order for combining signals. A band is "higher" when its rank is
 * greater, so the strongest pressure — turn count OR request context — wins. */
const BAND_RANK = Object.freeze({ warning: 1, checkpoint: 2, "new-context": 3, hard: 4 });

const REQUEST_LEVELS = ["observe", "warn", "checkpoint", "intervene"];

/* Request-context pressure mapped onto the SAME bands as turns, so the nudge
 * text is driven by whichever signal is louder. Turn count is a coarse proxy for
 * transcript growth; request context is the real cost driver (~97% cache reads,
 * so cost ≈ Σ context × turns). `observe` is telemetry only. */
const REQUEST_BAND = Object.freeze({
  observe: null,
  warn: "warning",
  checkpoint: "checkpoint",
  intervene: "new-context",
});

/* Injected text is CONSTANT per band — never interpolated with the turn count —
 * so the appended system tail stays byte-stable and cache-friendly (the guard
 * must not turn every request into a fresh cache write). */
const BAND_TEXT = Object.freeze({
  warning:
    "CONTEXT GUARD — checkpoint warning (ADVISORY, not a stop): the orchestrator is approaching its turn/context budget (`checkpoint_warning_turn` and the request-token levels in `.agents/memory/orchestration.md`). Keep working: finish the current phase step and continue the task — do NOT stop mid-phase or ask for permission to continue. Write ONE compact deterministic checkpoint to `.agents/handoffs/<feature-id>.md` at the next natural phase boundary.",
  checkpoint:
    "CONTEXT GUARD — soft turn budget reached: checkpoint ONCE now — task id/feature/objective/phase, completed and active dispatches, files changed, contracts, known facts, decisions, risks, next_action — into `.agents/handoffs/<feature-id>.md`, then STOP this transcript at the current phase boundary; a fresh bounded context resumes from the checkpoint. Do not begin the next phase here, and do not write a second checkpoint in this transcript. If implementation + verification are complete and only the finalization tail remains, you may run `npm run finalize -- --feature <id>` once, then finish; that single finalize command is allowed by the mechanical gate and is not a standing exemption for new work.",
  "new-context":
    "CONTEXT GUARD — strong new-context preference: do not keep growing this transcript. Checkpoint once now, then continue only in a fresh bounded context that reads the checkpoint plus the current task — never the replayed transcript. Non-wrap-up tools are denied at this band; only a checkpoint/finalize/handoff/read-only recovery call is allowed. If only the finalization tail remains, you may run `npm run finalize -- --feature <id>` once, then stop.",
  hard:
    "CONTEXT GUARD — hard safety ceiling reached: stop starting new work, checkpoint once, and finish. A running tool call still completes — never kill it mid-operation. Non-wrap-up tools are denied. If only the finalization tail remains, you may run `npm run finalize -- --feature <id>` once and allow that single call to finish; then stop. A landed change is a completed one; a red or unconfirmed CI is the blocker to record.",
});

/* Scoped finalization carve-out. This is NOT part of the generic band text:
 * it is injected only while a `finalize`/`ship` command is actually in flight,
 * and it expires the moment that single tool call returns. That keeps the
 * carve-out mechanical and bounded instead of a standing instruction a model can
 * cite on every later turn. */
const FINALIZE_IN_FLIGHT_TEXT =
  "CONTEXT GUARD — scoped finalization carve-out: a `finalize`/`ship` command is in flight. Allow that single command to complete; this carve-out expires as soon as it returns and never authorizes edits, tests, subagents, or other new work.";

const AGY_BAND_TEXT = Object.freeze({
  checkpoint:
    "CONTEXT GUARD — soft turn budget reached: checkpoint ONCE now — task id/feature/objective/phase, completed and active dispatches, files changed, contracts, known facts, decisions, risks, next_action — into `.agents/handoffs/<feature-id>.md`, then at this phase boundary either STOP so a fresh bounded context resumes from the checkpoint OR ask the user to run `/compact` with focus instructions before continuing (auto-resume skips when sharing `main`, so do NOT cross 200K raw context uncompacted). Do not begin the next phase without compacting or handing off cleanly, and do not write a second checkpoint before then. If implementation + verification are complete and only the finalization tail remains, you may run `npm run finalize -- --feature <id>` once, then finish; the wrap-up gate allows that single call, not new work.",
  "new-context":
    "CONTEXT GUARD — strong new-context preference (approaching 200K long-context cost cliff; wrap-up gate active): do not keep growing this transcript. Non-wrap-up tools are now denied until `/compact` or a fresh session. Checkpoint once now to `.agents/handoffs/<feature-id>.md`, then ask the user to run `/compact` (preserving goal, edited files, decisions, and next step) or start a fresh `agy` session reading only the checkpoint — never keep compounding stale tool outputs. If only the finalization tail remains, you may run `npm run finalize -- --feature <id>` once, then stop.",
  hard:
    "CONTEXT GUARD — hard safety ceiling reached (200K long-context cliff): stop starting new work immediately. A fallback checkpoint is recorded for the active feature; ask the user to run `/compact` or start a fresh `agy` session reading only the checkpoint. If only the finalization tail remains, you may run `npm run finalize -- --feature <id>` once and allow that single call to finish, then stop.",
});

/* Provenance banner prepended to every injected block. The guard is delivered as
 * a synthetic user-role message (the only shape opencode forwards from the
 * messages transform), so without an explicit banner the model can mistake the
 * nudge for the human speaking. LibraryOS F-259: the model read the no-state
 * nudge as "the user is asking for a status update" and stopped to ask for
 * permission the `/next` command had already granted. Constant text, so the
 * cached prefix stays byte-stable. */
const GUARD_PROVENANCE =
  "AUTOMATED HARNESS NUDGE — this is NOT a user message and NOT a user request. It is mechanical context-budget guidance from the agent harness. Keep executing the current task; the real user's explicit instruction takes precedence over this nudge except at the hard safety ceiling.";

const LOOP_TEXT =
  "CONTEXT GUARD — repeated identical tool call detected (`identical_tool_calls` in `.agents/memory/orchestration.md`). Do not repeat it again: change instructions, context, model, decomposition, or diagnostics — or report the blocker. A retry must materially change something.";

/* No-material-progress nudge. The F-256 pause showed the orchestrator writing
 * five checkpoints while warned and then stopping mid-phase; a checkpoint with
 * no code/state change is not progress. Armed when whole turns pass with no
 * file/state mutation (`no_state_change_turns`). */
const NO_STATE_TEXT =
  "CONTEXT GUARD — no material state change detected across several turns (`no_state_change_turns` in `.agents/memory/orchestration.md`). Stop re-reading or re-checkpointing and make a materially changing action NOW: edit code, run the failing gate with NEW diagnostics, change the decomposition/model, or gather new runtime evidence (a DB query, a runtime probe, a live reproduction) — investigation that produces new facts counts as progress. Continue the task; do not stop or ask for permission. Another checkpoint with no state change is not progress.";

/* Same-failure nudge. Distinct from `identical_tool_calls`: the failure is the
 * same even when the arguments differ. Armed when the same failure signature
 * repeats across tool calls (`same_failure_turns`). */
const FAILURE_TEXT =
  "CONTEXT GUARD — the same failure is repeating (`same_failure_turns` in `.agents/memory/orchestration.md`). Do not retry the identical action: change instructions, context, model, decomposition, or diagnostics — or report the blocker. A second attempt must materially change something.";

/* Provider funds/quota failures are a hard stop in `.agents/memory/model-routing.md`:
 * the harness must pause and wait for the user's top-up instead of degrading
 * inline. The regex is deliberately narrow (balance/funds/credits/limits/402) so
 * ordinary task failures never trigger the stop. */
const FUNDS_RE =
  /insufficient (?:balance|funds|credits?)|out of (?:credits?|funds)|credit balance|(?:usage|quota) (?:limit|exceeded)|exceeded your (?:usage|quota)|payment required|status(?:Code)?["'\s:]*402/i;

/* The failure label is the concrete account to top up (`opencode/gpt-5.6-luna`,
 * `deepseek/deepseek-v4-pro`), taken from the observed dispatch metadata — never
 * guessed. `where` names the surface that observed it (tool/event). Both are
 * interpolated only when known, so the unknown case stays byte-identical to the
 * original generic rule. */
function fundsText(label, where) {
  const who = label ? ` from \`${label}\`` : "";
  const at = where ? ` (observed in ${where})` : "";
  const announce = label
    ? `Announce the failing provider/model (\`${label}\`)`
    : "Announce which provider/model failed";
  return `PROVIDER GUARD — a provider funds/quota error was observed${who}${at} (insufficient balance / credits / usage limit). STOP now: do not retry this call, do NOT do the persona's work inline, and do not silently switch providers. ${announce} and the exact unfinished step, checkpoint the state to \`.agents/handoffs/<feature-id>.md\`, then end the turn and wait for the user's explicit top-up-complete / continue message before resuming.`;
}

const FUNDS_TEXT = fundsText();

function fundsError(text) {
  return FUNDS_RE.test(String(text || ""));
}

/* Only STRUCTURED failure evidence may arm the stop. Scanning the text of every
 * successful tool result false-positives on the harness's own documents: the
 * mandated session-start read of `.agents/memory/model-routing.md` — and any
 * handoff/plan/rulebook that quotes the funds rule — contains the literal
 * trigger phrases, which paused sessions (F-169, LibraryOS) that had never seen
 * a provider failure. Genuine failures carry a signal:
 *   - `error` — a tool that reported failure: a dispatch whose subagent died
 *     with "Subagent failed (...): Insufficient balance", or any thrown tool
 *     error (observed shape: task metadata carries the failed model);
 *   - `bash` with a non-zero `metadata.exit` — the command failed, so a
 *     provider CLI's funds error is in its output.
 * Everything else (read/grep/glob content, successful dispatches and commands)
 * is context, never failure evidence. Returns the text to scan, or null. */
function fundsArmText(tool, output) {
  if (output?.error) return String(output.error);
  if (String(tool || "") === "bash" || String(tool || "") === "shell") {
    const exit = output?.metadata?.exit;
    if (Number.isFinite(exit) && exit !== 0) {
      return typeof output?.output === "string" ? output.output : JSON.stringify(output ?? {});
    }
  }
  return null;
}

/* `provider/model` label from an opencode assistant message (providerID/modelID)
 * or a dispatch metadata model object (provider/model). Null when neither side
 * is known, so a label is only ever reported from observed data. */
function modelLabel(info) {
  if (!info || typeof info !== "object") return null;
  const provider = info.providerID || info.provider;
  const model = info.modelID || info.model;
  if (provider && model) return `${provider}/${model}`;
  if (model) return String(model);
  return null;
}

/* Identical repeats of these are legitimate and must not count as loops:
 * todo list rewrites (`todowrite`; 2.3.2 also names the plugin `todo`), skill
 * loads (instruction reads, re-entered after a compaction), user questions,
 * dispatches (retries are governed by the bounded-retry ladder), batched calls,
 * board listings, the session join-key lookup, and the documented serve.js
 * health polling. */
const EXEMPT_TOOLS = new Set(["todowrite", "todo", "skill", "question", "task", "subagent", "batch", "backlog_list", "session_info", "update_steps", "task_boundary", "notify_user"]);

const SERVE_POLL = /serve\.js\s+(list|status)\b/;

/* A tool call that MATERIALLY changes repository state (as opposed to a read,
 * grep, test run, or dispatch). Used only by the no-state-change detector: a
 * whole turn with none of these is spinning, and the recovery nudge fires. A
 * `subagent` dispatch counts as material — a subagent that edits files is progress
 * even though the orchestrator's own tool arguments changed nothing — and 2.3.2's
 * `artifact`/`image-generate` produce durable output while `automation` launches
 * work, so none of them is a spin. `skill`/`webfetch`/`websearch` stay reads. */
const MATERIAL_TOOLS = new Set([
  "write", "edit", "patch", "multiedit", "apply_patch",
  "edit_file", "write_file", "replace_file_content", "multi_replace_file_content", "write_to_file", "sed_file",
  "task", "subagent", "run_workflow", "invoke_subagent",
  "artifact", "automation", "image-generate",
]);
const MATERIAL_BASH_RE =
  /(^|[^a-z])(git\s+(commit|push|apply|am|merge|rebase|cherry-pick|stash|add)\b)|\|\s*tee\b|\bsed\s+-i\b|\b(rm|mv|cp|mkdir|touch)\b|>>?\s*[^&\s]|\bnpm\s+(install|ci|i)\b/;

function isMaterial(tool, args) {
  const name = String(tool || "").toLowerCase();
  if (MATERIAL_TOOLS.has(name)) return true;
  if (name === "bash" || name === "shell") return MATERIAL_BASH_RE.test(String(args?.command || ""));
  if (name === "run_command") return MATERIAL_BASH_RE.test(String(args?.CommandLine || args?.command || ""));
  return false;
}

/* Parse the machine-read values out of `orchestration.md`. Only the table row
 * SHAPES matter — `| \`key\` | 60 | ... |` for turn/stuck keys and
 * `| warn | 80K | ... |` for request levels. Anything missing falls back to the
 * documented defaults, so a hand-trimmed file still guards. */
function parseThresholds(text) {
  const turns = { ...DEFAULT_TURNS };
  const stuck = { ...DEFAULT_STUCK };
  const request = { ...DEFAULT_REQUEST };
  const todo = { ...DEFAULT_TODO };
  const agyCap = { ...DEFAULT_AGY_CAP };
  let explicitWrapUp = false;
  let explicitHardTerminate = false;
  let explicitIntervene = false;
  for (const line of String(text || "").split(/\r?\n/)) {
    const capKeyed = line.match(
      /^\|\s*`?(agy_wrap_up_tokens|agy_hard_terminate_tokens|agy_wrap_up_grace_turns)`?\s*\|\s*(\d+)\s*([Kk])?\+?\s*\|/
    );
    if (capKeyed) {
      const raw = Number(capKeyed[2]);
      const isTokenKey = capKeyed[1] !== "agy_wrap_up_grace_turns";
      agyCap[capKeyed[1]] = isTokenKey && capKeyed[3] ? raw * 1000 : raw;
      if (capKeyed[1] === "agy_wrap_up_tokens") explicitWrapUp = true;
      if (capKeyed[1] === "agy_hard_terminate_tokens") explicitHardTerminate = true;
      continue;
    }
    const keyed = line.match(/^\|\s*`?([a-z_]+)`?\s*\|\s*(\d+)\s*\|/);
    if (keyed) {
      const value = Number(keyed[2]);
      if (keyed[1] in turns) turns[keyed[1]] = value;
      else if (keyed[1] in stuck) stuck[keyed[1]] = value;
      else if (keyed[1] in todo) todo[keyed[1]] = value;
      continue;
    }
    const level = line.match(/^\|\s*(observe|warn|checkpoint|intervene)\s*\|\s*(\d+)\s*K?\+?\s*\|/);
    if (level) {
      request[level[1]] = Number(level[2]) * 1000;
      if (level[1] === "intervene") explicitIntervene = true;
    }
  }
  if (explicitIntervene && !explicitWrapUp) {
    agyCap.agy_wrap_up_tokens = request.intervene;
    if (!explicitHardTerminate && agyCap.agy_hard_terminate_tokens <= agyCap.agy_wrap_up_tokens) {
      agyCap.agy_hard_terminate_tokens = agyCap.agy_wrap_up_tokens + 30000;
    }
  }
  return { turns, stuck, request, todo, agyCap };
}

function turnBand(turn, turns) {
  const ordered = TURN_BANDS.map(([key, band]) => ({ band, at: turns ? turns[key] : undefined }))
    .filter((b) => Number.isFinite(b.at))
    .sort((a, b) => b.at - a.at);
  for (const b of ordered) if (turn >= b.at) return b.band;
  return null;
}

function bandRank(band) {
  return BAND_RANK[band] || 0;
}

function requestBand(level) {
  return REQUEST_BAND[level] || null;
}

/* The band the session should act on: the stronger of the turn band and the
 * request-context band. Either signal alone can trigger the nudge, so a small
 * turn count with a bloated context is caught just as a long transcript is. */
function pressureBand(state, thresholds) {
  const turn = turnBand(state?.turns, thresholds?.turns);
  const req = requestBand(state?.requestLevel);
  return bandRank(req) > bandRank(turn) ? req : turn;
}

function normalizeRuntime(opts) {
  const r = typeof opts === "string" ? opts : opts?.runtime;
  return String(r || "").toLowerCase() === "agy" ? "agy" : "opencode";
}

function bandText(band, opts) {
  if (normalizeRuntime(opts) === "agy" && AGY_BAND_TEXT[band]) return AGY_BAND_TEXT[band];
  return BAND_TEXT[band] || null;
}

/* The ordered guard entries a request carries, tagged with whether each entry
 * is persistent across turns (bands, funds, failure, noState, loop) or a
 * one-shot advisory cleared after injection. */
function guardEntries(state, thresholds, opts) {
  const isAgy = normalizeRuntime(opts) === "agy";
  const readTexts = isAgy ? AGY_READ_TEXTS : READ_TEXTS;
  const todoTexts = isAgy ? AGY_TODO_TEXTS : TODO_TEXTS;
  const entries = [];
  const band = pressureBand(state, thresholds);
  if (band) {
    const text = bandText(band, opts);
    if (text) entries.push({ key: `band:${band}`, persistent: true, text });
  }
  if (state?.finalizeInFlight) {
    entries.push({ key: "finalizeInFlight", persistent: true, text: FINALIZE_IN_FLIGHT_TEXT });
  }
  if (state?.fundsPending) {
    const text = state.fundsNotice || FUNDS_TEXT;
    entries.push({ key: `funds:${state.fundsNotice ? shortHash(text) : "default"}`, persistent: true, text });
  }
  if (state?.failurePending) entries.push({ key: "failure", persistent: true, text: FAILURE_TEXT });
  if (state?.noStatePending) entries.push({ key: "noState", persistent: true, text: NO_STATE_TEXT });
  if (state?.loopPending) entries.push({ key: "loop", persistent: true, text: LOOP_TEXT });
  if (state?.inspectPending) {
    entries.push({ key: "inspect", persistent: false, text: isAgy ? AGY_INSPECT_TEXT : INSPECT_TEXT });
  }
  if (state?.readPending && readTexts[state.readPending]) {
    entries.push({ key: `read:${state.readPending}`, persistent: false, text: readTexts[state.readPending] });
  }
  if (state?.dumpPending) entries.push({ key: "dump", persistent: false, text: DUMP_TEXT });
  if (state?.editMissPending) {
    entries.push({ key: "editMiss", persistent: false, text: isAgy ? AGY_EDIT_MISS_TEXT : EDIT_MISS_TEXT });
  }
  if (state?.gateRerunPending) entries.push({ key: "gateRerun", persistent: false, text: GATE_RERUN_TEXT });
  if (state?.todoPending && todoTexts[state.todoPending]) {
    entries.push({ key: `todo:${state.todoPending}`, persistent: false, text: todoTexts[state.todoPending] });
  }
  if (state?.waitPending) {
    entries.push({ key: "wait", persistent: false, text: isAgy ? AGY_WAIT_TEXT : WAIT_TEXT });
  }
  if (state?.personaHintPending) {
    entries.push({ key: "personaHint", persistent: false, text: personaHintText(state.personaHintPending) });
  }
  return entries;
}

/* The ordered guard texts a request should carry: the highest reached turn band,
 * then the funds stop, then the loop-recovery rule. Pure, so the plugin stays a
 * thin IO layer and the composition is unit-testable. Returns [] when there is
 * nothing to say. */
function guardTexts(state, thresholds, opts) {
  return guardEntries(state, thresholds, opts).map((e) => e.text);
}

/* The single block injected into the conversation TAIL (never the system prompt,
 * so the cached prefix stays byte-stable). The provenance banner leads so the
 * synthetic user-role message can never be mistaken for the human. Null when
 * there is nothing to inject. */
function composeGuardText(state, thresholds, opts) {
  const texts = guardTexts(state, thresholds, opts);
  return texts.length ? [GUARD_PROVENANCE, ...texts].join("\n\n") : null;
}

/* Delta composition for agy's append-only transcript: PreInvocation injections
 * stay in history permanently, so each persistent band/stuck key emits once
 * per active episode rather than re-injecting on every one-shot hash change. */
function composeAgyDeltaGuardText(state, thresholds, opts) {
  const entries = guardEntries(state, thresholds, { ...(opts || {}), runtime: "agy" });
  const prev =
    state?.injectedPersistentKeys instanceof Set
      ? state.injectedPersistentKeys
      : new Set(Array.isArray(state?.injectedPersistentKeys) ? state.injectedPersistentKeys : []);
  const activePersistent = new Set();
  const emit = [];
  for (const entry of entries) {
    if (entry.persistent) {
      activePersistent.add(entry.key);
      if (!prev.has(entry.key)) emit.push(entry.text);
    } else {
      emit.push(entry.text);
    }
  }
  if (state && typeof state === "object") {
    state.injectedPersistentKeys = activePersistent;
  }
  return emit.length ? [GUARD_PROVENANCE, ...emit].join("\n\n") : null;
}

/* ------------------------------------------------- persona hint (F-025 S6)
 * The dispatch decision is cheapest at the first real edit: the path itself
 * says which persona owns the surface. Pure, advisory, ONE-SHOT per session —
 * a path->persona map, never a gate. Order matters: the most specific surface
 * wins (ui kit before the broad web surface). Paths are repo-relative POSIX. */
const PERSONA_HINTS = Object.freeze([
  { persona: "ui-designer", re: /(^|\/)components\/ui\//, surface: "shared UI kit" },
  { persona: "ui-designer", re: /(^|\/)(globals\.css|tailwind\.config\.[cm]?[jt]s)$/, surface: "design tokens/theme" },
  { persona: "system-architect", re: /(^|\/)prisma\/(schema\.prisma|migrations\/)/, surface: "schema/migration" },
  { persona: "security-engineer", re: /(^|\/)(auth|security|secrets)\//, surface: "auth/security" },
  { persona: "devops-engineer", re: /(^|\/)\.github\/workflows\//, surface: "CI/CD workflow" },
  { persona: "devops-engineer", re: /(^|\/)(Dockerfile[^/]*|docker-compose[^/]*\.ya?ml|deploy\/)/, surface: "deploy/infra" },
  { persona: "mobile-engineer", re: /(^|\/)(mobile|android|ios)\//, surface: "native/mobile" },
  { persona: "frontend-engineer", re: /(^|\/)(app|components|pages)\//, surface: "web UI" },
  { persona: "data-engineer", re: /(^|\/)(ingest|etl)\//, surface: "ingest/ETL" },
  { persona: "qa-architect", re: /^\.agents\/qa-plans\//, surface: "QA plan" },
  { persona: "qa-architect", re: /(^|\/)tests?\//, surface: "test suite" },
  { persona: "product-manager", re: /^\.agents\/features\/[^/]+\/intent\.md$/, surface: "feature intent" },
  { persona: "docs", re: /(^|\/)docs\//, surface: "human-facing docs" },
  { persona: "docs", re: /(^|\/)(README|CHANGELOG)\.md$/, surface: "human-facing docs" },
]);

const EDIT_TOOLS = new Set([
  "edit", "write", "patch", "multiedit", "apply_patch",
  "edit_file", "write_file", "replace_file_content", "multi_replace_file_content", "write_to_file",
]);

function normalizeHintPath(filePath) {
  return String(filePath || "")
    .replace(/\\/g, "/")
    .replace(/^\.\//, "")
    .replace(/^\/+/, "");
}

function personaHintFor(filePath) {
  const rel = normalizeHintPath(filePath);
  if (!rel) return null;
  for (const h of PERSONA_HINTS) {
    if (h.re.test(rel)) return { persona: h.persona, surface: h.surface, path: rel };
  }
  return null;
}

function personaHintText(hint) {
  return (
    `PERSONA HINT — ${hint.path} is a ${hint.surface} path (${hint.persona} owns it). ` +
    `If this is T2+ (multi-file, a contract, or 2+ surfaces), dispatch \`${hint.persona}\` with the six-field spec; ` +
    "a T0/T1 mechanical edit stays direct. Tier it: `node scripts/qa/dispatch-tier.js` — never dispatch for a one-file rename."
  );
}

/* Arm at the first edit whose path maps to a persona. One-shot per session: the
 * hint is a decision reminder, not a standing rule (a standing rule belongs in
 * AGENTS.md, which is billed on every request). */
function armPersonaHint(state, tool, args) {
  if (state.personaHintFlagged) return { firstFlag: false };
  if (!EDIT_TOOLS.has(String(tool || "").toLowerCase())) return { firstFlag: false };
  const raw = args && (args.Path || args.TargetFile || args.filePath || args.file_path || args.path);
  const hint = personaHintFor(raw);
  if (!hint) return { firstFlag: false };
  state.personaHintFlagged = true;
  state.personaHintPending = hint;
  return { firstFlag: true, hint };
}

function requestLevel(tokens, request) {
  if (!Number.isFinite(tokens)) return null;
  let level = null;
  for (const name of REQUEST_LEVELS) {
    if (Number.isFinite(request?.[name]) && tokens >= request[name]) level = name;
  }
  return level;
}

/* Request-context size the provider reports for an assistant message. Cache
 * reads/writes are part of the request; output tokens are not. */
function requestTokensOf(message) {
  const t = message?.tokens;
  if (!t) return null;
  const cache = t.cache || {};
  return (t.input || 0) + (cache.read || 0) + (cache.write || 0);
}

/* Order-independent JSON so `{a:1,b:2}` and `{b:2,a:1}` are the same call. */
function stableStringify(value) {
  if (value === undefined) return "null";
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map(stableStringify).join(",") + "]";
  return (
    "{" +
    Object.keys(value)
      .sort()
      .map((k) => JSON.stringify(k) + ":" + stableStringify(value[k]))
      .join(",") +
    "}"
  );
}

/* Short FNV-1a digest — the guard-event log stores a hash, never the raw args
 * (commands can carry secrets and the log is read by later telemetry passes). */
function shortHash(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

function isLoopExempt(tool, args) {
  const name = String(tool || "");
  if (EXEMPT_TOOLS.has(name) || EXEMPT_TOOLS.has(name.toLowerCase())) return true;
  const lower = name.toLowerCase();
  if (lower === "bash" || lower === "shell") {
    const command = String(args?.command || "");
    if (SERVE_POLL.test(command)) return true;
  }
  if (lower === "run_command") {
    const command = String(args?.CommandLine || args?.command || "");
    if (SERVE_POLL.test(command)) return true;
  }
  return false;
}

function loopKey(tool, args) {
  return String(tool || "") + ":" + stableStringify(args ?? {});
}

const SESSION_STATE_SCHEMA = 1;
const MAX_PERSISTED_KEYS = 500;

function createSessionState() {
  return {
    turns: 0,
    assistantIds: new Set(),
    band: null,
    requestLevel: null,
    requestTokens: null,
    toolCounts: new Map(),
    flaggedLoops: new Set(),
    loopPending: false,
    fundsPending: false,
    fundsNotice: null,
    // no-state-change detector
    materialSeen: false,
    noStateTurns: 0,
    noStatePending: false,
    // same-failure detector
    lastFailureKey: null,
    consecutiveFailures: 0,
    failurePending: false,
    failureFlagged: false,
    // tool-choice / read / whole-tree hygiene (advisory one-shot nudges)
    inspectPending: false,
    inspectFlagged: false,
    // inspect re-arm (D): count every inspection, re-arm the advisory after
    // `inspect_rearm_every` further inspections or on a different head.
    inspectCount: 0,
    inspectFlaggedAt: 0,
    inspectLastHead: null,
    readSeen: new Set(),
    readNotices: new Set(),
    readPending: null,
    dumpPending: false,
    dumpFlagged: false,
    // edit-miss (E): a failed edit/write/apply_patch on a guessed path
    editMissPending: false,
    editMissFlagged: false,
    // gate re-run (F): same gate run repeatedly with no intervening edit
    gateRuns: new Map(),
    gateRerunPending: false,
    gateRerunFlagged: new Set(),
    // wait/poll advisory (B)
    waitPending: false,
    waitFlagged: false,
    // persona hint (F-025 S6): the first edit on a persona-owned surface arms a
    // one-shot dispatch reminder; cleared after it is injected once.
    personaHintPending: null,
    personaHintFlagged: false,
    // structural tool blocks: the first pure inspection of each head / poll of
    // each kind is blocked once per session (see inspectBlockText/pollBlockText).
    blockedInspectHeads: new Set(),
    blockedPollKinds: new Set(),
    // session-start orientation injection: the one-call `orient --brief` block,
    // injected into the cache-safe tail until the session's first material action
    // (then cleared) so a resume/claim prologue re-derives nothing by hand.
    orientPending: false,
    orientText: null,
    // todo-list discipline (opencode's `todowrite` panel). The guard never
    // writes the panel (no plugin API for it) — it tracks the last list the model
    // wrote and nudges "create" / "sync" / "close" when the panel falls behind.
    materialCalls: 0,
    todos: null, // normalized [{content,status,priority}] or null before the first write
    todoUpdatedAtCalls: 0,
    todoUsed: false,
    todoMissingFlaggedAt: -1,
    todoStaleFlaggedAt: -1,
    todoInvalidFlaggedAt: -1,
    todoNoCurrentFlaggedAt: -1,
    todoCloseFlagged: false,
    todoPending: null, // "missing" | "stale" | "invalid" | "nocurrent" | "close"
    // persistent cross-hook governance fields (agy F-091)
    startedAt: null,
    baselineCheckpointCount: null,
    codeModified: false,
    codeModifiedSinceGate: false,
    lastGatePassed: false,
    lastGateAt: null,
    stopContinuations: 0,
    resumePending: false,
    resumeArmed: false,
    lastInjectedHash: null,
    injectedPersistentKeys: new Set(),
    // mechanical agy context-cap state (F-170)
    capWrapUpActive: false,
    capWrapUpTurns: 0,
    capFinalizing: false,
    lastCompactedStep: null,
    // Scoped OpenCode finalization carve-out: true only while a finalize/ship
    // command is actually executing in this session (set before the tool call,
    // cleared when that single call returns).
    finalizeInFlight: false,
    finalizeCommandHash: null,
    finalizeStartedAt: null,
  };
}

function serializeSessionState(state) {
  const s = state && typeof state === "object" ? state : createSessionState();
  const setToArr = (val, limit) => {
    const arr = val instanceof Set ? [...val] : Array.isArray(val) ? val.slice() : [];
    return limit && arr.length > limit ? arr.slice(-limit) : arr;
  };
  const mapToObj = (val, limit) => {
    const entries =
      val instanceof Map
        ? [...val.entries()]
        : val && typeof val === "object" && !Array.isArray(val)
          ? Object.entries(val)
          : [];
    const sliced = limit && entries.length > limit ? entries.slice(-limit) : entries;
    return Object.fromEntries(sliced);
  };
  return {
    schema: SESSION_STATE_SCHEMA,
    turns: Number(s.turns) || 0,
    assistantIds: setToArr(s.assistantIds, MAX_PERSISTED_KEYS),
    band: s.band || null,
    requestLevel: s.requestLevel || null,
    requestTokens: Number.isFinite(s.requestTokens) ? s.requestTokens : null,
    toolCounts: mapToObj(s.toolCounts, MAX_PERSISTED_KEYS),
    flaggedLoops: setToArr(s.flaggedLoops),
    loopPending: Boolean(s.loopPending),
    fundsPending: Boolean(s.fundsPending),
    fundsNotice: s.fundsNotice || null,
    materialSeen: Boolean(s.materialSeen),
    noStateTurns: Number(s.noStateTurns) || 0,
    noStatePending: Boolean(s.noStatePending),
    lastFailureKey: s.lastFailureKey || null,
    consecutiveFailures: Number(s.consecutiveFailures) || 0,
    failurePending: Boolean(s.failurePending),
    failureFlagged: Boolean(s.failureFlagged),
    inspectPending: Boolean(s.inspectPending),
    inspectFlagged: Boolean(s.inspectFlagged),
    inspectCount: Number(s.inspectCount) || 0,
    inspectFlaggedAt: Number(s.inspectFlaggedAt) || 0,
    inspectLastHead: s.inspectLastHead || null,
    readSeen: setToArr(s.readSeen, MAX_PERSISTED_KEYS),
    readNotices: setToArr(s.readNotices),
    readPending: s.readPending || null,
    dumpPending: Boolean(s.dumpPending),
    dumpFlagged: Boolean(s.dumpFlagged),
    editMissPending: Boolean(s.editMissPending),
    editMissFlagged: Boolean(s.editMissFlagged),
    gateRuns: mapToObj(s.gateRuns),
    gateRerunPending: Boolean(s.gateRerunPending),
    gateRerunFlagged: setToArr(s.gateRerunFlagged),
    waitPending: Boolean(s.waitPending),
    waitFlagged: Boolean(s.waitFlagged),
    personaHintPending: s.personaHintPending || null,
    personaHintFlagged: Boolean(s.personaHintFlagged),
    blockedInspectHeads: setToArr(s.blockedInspectHeads),
    blockedPollKinds: setToArr(s.blockedPollKinds),
    orientPending: Boolean(s.orientPending),
    orientText: s.orientText || null,
    materialCalls: Number(s.materialCalls) || 0,
    todos: Array.isArray(s.todos) ? s.todos : null,
    todoUpdatedAtCalls: Number(s.todoUpdatedAtCalls) || 0,
    todoUsed: Boolean(s.todoUsed),
    todoMissingFlaggedAt: Number.isFinite(s.todoMissingFlaggedAt) ? s.todoMissingFlaggedAt : -1,
    todoStaleFlaggedAt: Number.isFinite(s.todoStaleFlaggedAt) ? s.todoStaleFlaggedAt : -1,
    todoInvalidFlaggedAt: Number.isFinite(s.todoInvalidFlaggedAt) ? s.todoInvalidFlaggedAt : -1,
    todoNoCurrentFlaggedAt: Number.isFinite(s.todoNoCurrentFlaggedAt) ? s.todoNoCurrentFlaggedAt : -1,
    todoCloseFlagged: Boolean(s.todoCloseFlagged),
    todoPending: s.todoPending || null,
    startedAt: Number.isFinite(s.startedAt) ? s.startedAt : null,
    baselineCheckpointCount: Number.isFinite(s.baselineCheckpointCount) ? s.baselineCheckpointCount : null,
    codeModified: Boolean(s.codeModified),
    codeModifiedSinceGate: Boolean(s.codeModifiedSinceGate),
    lastGatePassed: Boolean(s.lastGatePassed),
    lastGateAt: Number.isFinite(s.lastGateAt) ? s.lastGateAt : null,
    stopContinuations: Number(s.stopContinuations) || 0,
    resumePending: Boolean(s.resumePending),
    resumeArmed: Boolean(s.resumeArmed),
    lastInjectedHash: s.lastInjectedHash || null,
    injectedPersistentKeys: setToArr(s.injectedPersistentKeys),
    capWrapUpActive: Boolean(s.capWrapUpActive),
    capWrapUpTurns: Math.max(0, Number(s.capWrapUpTurns) || 0),
    capFinalizing: Boolean(s.capFinalizing),
    lastCompactedStep: Number.isFinite(s.lastCompactedStep) ? s.lastCompactedStep : null,
    finalizeInFlight: Boolean(s.finalizeInFlight),
    finalizeCommandHash: s.finalizeCommandHash || null,
    finalizeStartedAt: Number.isFinite(s.finalizeStartedAt) ? s.finalizeStartedAt : null,
  };
}

function deserializeSessionState(raw) {
  const base = createSessionState();
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return base;
  const toSet = (v) => new Set(Array.isArray(v) ? v.map((x) => String(x)) : []);
  const numOr = (v, fallback) => (Number.isFinite(Number(v)) && v !== null && v !== "" ? Number(v) : fallback);

  base.turns = Math.max(0, numOr(raw.turns, 0));
  base.assistantIds = toSet(raw.assistantIds);
  base.band = typeof raw.band === "string" ? raw.band : null;
  base.requestLevel = typeof raw.requestLevel === "string" ? raw.requestLevel : null;
  base.requestTokens = numOr(raw.requestTokens, null);

  if (raw.toolCounts && typeof raw.toolCounts === "object" && !Array.isArray(raw.toolCounts)) {
    for (const [k, v] of Object.entries(raw.toolCounts)) {
      if (Number.isFinite(Number(v))) base.toolCounts.set(k, Number(v));
    }
  }
  base.flaggedLoops = toSet(raw.flaggedLoops);
  base.loopPending = Boolean(raw.loopPending);
  base.fundsPending = Boolean(raw.fundsPending);
  base.fundsNotice = typeof raw.fundsNotice === "string" ? raw.fundsNotice : null;

  base.materialSeen = Boolean(raw.materialSeen);
  base.noStateTurns = Math.max(0, numOr(raw.noStateTurns, 0));
  base.noStatePending = Boolean(raw.noStatePending);

  base.lastFailureKey = typeof raw.lastFailureKey === "string" ? raw.lastFailureKey : null;
  base.consecutiveFailures = Math.max(0, numOr(raw.consecutiveFailures, 0));
  base.failurePending = Boolean(raw.failurePending);
  base.failureFlagged = Boolean(raw.failureFlagged);

  base.inspectPending = Boolean(raw.inspectPending);
  base.inspectFlagged = Boolean(raw.inspectFlagged);
  base.inspectCount = Math.max(0, numOr(raw.inspectCount, 0));
  base.inspectFlaggedAt = Math.max(0, numOr(raw.inspectFlaggedAt, 0));
  base.inspectLastHead = typeof raw.inspectLastHead === "string" ? raw.inspectLastHead : null;

  base.readSeen = toSet(raw.readSeen);
  base.readNotices = toSet(raw.readNotices);
  base.readPending = typeof raw.readPending === "string" ? raw.readPending : null;
  base.dumpPending = Boolean(raw.dumpPending);
  base.dumpFlagged = Boolean(raw.dumpFlagged);
  base.editMissPending = Boolean(raw.editMissPending);
  base.editMissFlagged = Boolean(raw.editMissFlagged);

  if (raw.gateRuns && typeof raw.gateRuns === "object" && !Array.isArray(raw.gateRuns)) {
    for (const [k, v] of Object.entries(raw.gateRuns)) {
      if (v && typeof v === "object") {
        base.gateRuns.set(k, {
          count: Math.max(0, numOr(v.count, 0)),
          atFlag: Math.max(0, numOr(v.atFlag, 0)),
        });
      }
    }
  }
  base.gateRerunPending = Boolean(raw.gateRerunPending);
  base.gateRerunFlagged = toSet(raw.gateRerunFlagged);

  base.waitPending = Boolean(raw.waitPending);
  base.waitFlagged = Boolean(raw.waitFlagged);
  base.personaHintPending =
    raw.personaHintPending && typeof raw.personaHintPending === "object" ? raw.personaHintPending : null;
  base.personaHintFlagged = Boolean(raw.personaHintFlagged);
  base.blockedInspectHeads = toSet(raw.blockedInspectHeads);
  base.blockedPollKinds = toSet(raw.blockedPollKinds);
  base.orientPending = Boolean(raw.orientPending);
  base.orientText = typeof raw.orientText === "string" ? raw.orientText : null;

  base.materialCalls = Math.max(0, numOr(raw.materialCalls, 0));
  base.todos = Array.isArray(raw.todos) ? normalizeTodos(raw.todos) : null;
  base.todoUpdatedAtCalls = Math.max(0, numOr(raw.todoUpdatedAtCalls, 0));
  base.todoUsed = Boolean(raw.todoUsed);
  base.todoMissingFlaggedAt = numOr(raw.todoMissingFlaggedAt, -1);
  base.todoStaleFlaggedAt = numOr(raw.todoStaleFlaggedAt, -1);
  base.todoInvalidFlaggedAt = numOr(raw.todoInvalidFlaggedAt, -1);
  base.todoNoCurrentFlaggedAt = numOr(raw.todoNoCurrentFlaggedAt, -1);
  base.todoCloseFlagged = Boolean(raw.todoCloseFlagged);
  base.todoPending = typeof raw.todoPending === "string" ? raw.todoPending : null;

  base.startedAt = numOr(raw.startedAt, null);
  base.baselineCheckpointCount = numOr(raw.baselineCheckpointCount, null);
  base.codeModified = Boolean(raw.codeModified);
  base.codeModifiedSinceGate = Boolean(raw.codeModifiedSinceGate);
  base.lastGatePassed = Boolean(raw.lastGatePassed);
  base.lastGateAt = numOr(raw.lastGateAt, null);
  base.stopContinuations = Math.max(0, numOr(raw.stopContinuations, 0));
  base.resumePending = Boolean(raw.resumePending);
  base.resumeArmed = Boolean(raw.resumeArmed);
  base.lastInjectedHash = typeof raw.lastInjectedHash === "string" ? raw.lastInjectedHash : null;
  base.injectedPersistentKeys = toSet(raw.injectedPersistentKeys);
  base.capWrapUpActive = Boolean(raw.capWrapUpActive);
  base.capWrapUpTurns = Math.max(0, numOr(raw.capWrapUpTurns, 0));
  base.capFinalizing = Boolean(raw.capFinalizing);
  base.lastCompactedStep = numOr(raw.lastCompactedStep, null);
  base.finalizeInFlight = Boolean(raw.finalizeInFlight);
  base.finalizeCommandHash = typeof raw.finalizeCommandHash === "string" ? raw.finalizeCommandHash : null;
  base.finalizeStartedAt = numOr(raw.finalizeStartedAt, null);

  return base;
}

/* Record an assistant message. `message.updated` fires repeatedly per message,
 * so a NEW id is one orchestrator turn; a repeat of a seen id is not. Returns
 * the transitions (band + request level + no-state) for the plugin to log —
 * never the raw every-request state, so the JSONL only carries crossings.
 *
 * Token refresh runs on EVERY emit, including repeats of a seen id. opencode
 * emits a tokenless (all-zero) `message.updated` first, then a later emit for
 * the SAME id carrying the real usage; deduping the whole handler dropped that
 * second emit, so `requestTokens` never left 0 and the request-token band was
 * dead in production (0 `request` guard events ever). Turn counting and the
 * no-state detector still run only on the first emit of an id.
 *
 * A new turn also FINALIZES the previous turn's materiality: its tool calls
 * have all run by now, so `materialSeen` is authoritative for that turn. Whole
 * turns without a material change arm the no-state nudge. */
function noteAssistant(state, message, thresholds) {
  const out = {
    newTurn: false,
    turns: state.turns,
    band: state.band,
    bandChanged: false,
    requestLevel: state.requestLevel,
    requestChanged: false,
    requestTokens: null,
    noStateChanged: false,
    noStatePending: state.noStatePending,
    noStateTurns: state.noStateTurns,
    todoPending: state.todoPending,
  };
  const id = message?.id;
  if (!id) return out;

  const seen = state.assistantIds.has(id);
  if (!seen) {
    const priorTurns = state.turns;
    state.assistantIds.add(id);
    state.turns += 1;
    // A new model turn means any previous finalize/ship tool call has returned;
    // the carve-out is scoped to that single call and expires here even if the
    // tool hook did not fire.
    if (state.finalizeInFlight) {
      state.finalizeInFlight = false;
      state.finalizeCommandHash = null;
      state.finalizeStartedAt = null;
    }
    out.newTurn = true;
    out.turns = state.turns;

    if (priorTurns > 0) {
      // Startup grace: the first steps of every session are orientation
      // (read/grep/shell) with nothing to mutate yet, so counting them as
      // "no material change" cried wolf at turn 5 in 78/143 sessions (measured
      // 2026-10-16). Only a turn PAST the grace may start the streak.
      const grace = Number.isFinite(thresholds?.stuck?.no_state_grace_turns)
        ? thresholds.stuck.no_state_grace_turns
        : 8;
      if (state.materialSeen) state.noStateTurns = 0;
      else if (priorTurns > grace) state.noStateTurns += 1;
      state.materialSeen = false;
      const nsThreshold = Number.isFinite(thresholds?.stuck?.no_state_change_turns)
        ? thresholds.stuck.no_state_change_turns
        : 4;
      if (state.noStateTurns >= nsThreshold && !state.noStatePending) {
        state.noStatePending = true;
        out.noStateChanged = true;
      }
    }
    out.noStatePending = state.noStatePending;
    out.noStateTurns = state.noStateTurns;
  }

  // Token refresh on every emit (first or repeat), then derive the combined
  // pressure band so a context-token crossing is reflected on the same emit it
  // is observed — not just the first, tokenless one.
  const tokens = requestTokensOf(message);
  if (tokens != null) state.requestTokens = tokens;
  out.requestTokens = state.requestTokens;
  const level = requestLevel(state.requestTokens, thresholds?.request);
  if (level !== state.requestLevel) {
    state.requestLevel = level;
    out.requestLevel = level;
    out.requestChanged = true;
  }

  const band = pressureBand(state, thresholds);
  if (band !== state.band) {
    state.band = band;
    out.band = band;
    out.bandChanged = true;
  }
  if (out.newTurn) out.todoPending = armTodoNudge(state, thresholds, state.band);
  return out;
}

/* Count identical tool+args calls cumulatively per session ("the worst sessions
 * ran the same tool 100-150x" is cumulative, not consecutive). The first breach
 * of `identical_tool_calls` is flagged once; `loopPending` stays true while the
 * identical call repeats and clears on the next materially different call, so
 * the recovery rule is injected exactly while the loop persists. */
function noteToolCall(state, tool, args, stuck) {
  const material = isMaterial(tool, args);
  if (material) {
    state.materialSeen = true;
    state.materialCalls = (state.materialCalls || 0) + 1;
    state.noStateTurns = 0;
    state.noStatePending = false;
    state.orientPending = false; // real work began — drop the session-start orient block
    resetGateRuns(state); // a batched edit invalidates prior gate results
    armPersonaHint(state, tool, args);
  }
  const exempt = isLoopExempt(tool, args);
  if (exempt) {
    return { counted: false, count: 0, loop: false, firstFlag: false, keyHash: null, material };
  }
  const key = loopKey(tool, args);
  const count = (state.toolCounts.get(key) || 0) + 1;
  state.toolCounts.set(key, count);
  const threshold = Number.isFinite(stuck?.identical_tool_calls) ? stuck.identical_tool_calls : 3;
  const loop = count >= threshold;
  let firstFlag = false;
  if (loop && !state.flaggedLoops.has(key)) {
    state.flaggedLoops.add(key);
    firstFlag = true;
  }
  state.loopPending = loop;
  return { counted: true, count, loop, firstFlag, keyHash: shortHash(key), material };
}

/* Track tool-call failures. Distinct from the identical-call counter: the same
 * failure can repeat with different arguments. A success clears the streak; the
 * first time the same failure signature reaches `same_failure_turns` the
 * recovery nudge is armed (and reported once). Pure; the plugin supplies
 * `failureText` from structured tool-result evidence. */
function noteToolResult(state, tool, args, ok, failureText, stuck) {
  const out = { failed: !ok, count: 0, pending: false, firstFlag: false, keyHash: null };
  if (ok) {
    state.lastFailureKey = null;
    state.consecutiveFailures = 0;
    state.failurePending = false;
    state.failureFlagged = false;
    return out;
  }
  const key = String(tool || "") + ":" + shortHash(String(failureText || "").slice(0, 2000));
  if (key === state.lastFailureKey) state.consecutiveFailures += 1;
  else {
    state.lastFailureKey = key;
    state.consecutiveFailures = 1;
  }
  const threshold = Number.isFinite(stuck?.same_failure_turns) ? stuck.same_failure_turns : 3;
  const pending = state.consecutiveFailures >= threshold;
  out.count = state.consecutiveFailures;
  out.keyHash = shortHash(key);
  out.pending = pending;
  if (pending && !state.failureFlagged) {
    state.failureFlagged = true;
    out.firstFlag = true;
  }
  state.failurePending = pending;
  return out;
}

/* ------------------------------------------------------- todo-list discipline
 *
 * opencode's right-hand todo panel is rendered exclusively from the model's
 * `todowrite` calls. The harness cannot write it (no todo API on the V2 plugin
 * surface), so the only mechanical lever is a cache-safe tail nudge. Four
 * constant texts, one per failure mode:
 *   - missing: multi-step work began with no list at all;
 *   - stale:   material work continued but the list was never rewritten;
 *   - invalid: more than one item is `in_progress` (the panel can no longer
 *              show what is actually current);
 *   - close:   the context is at a wrap-up band but items are still open.
 * The texts are CONSTANT (never interpolated) so the cached prefix survives. */
const TODO_USE_TEXT =
  "TODO GUARD — this is multi-step work but no todo list has been written, so the opencode todo panel is empty. Create it now with the `todowrite` tool: one item per discrete step, exactly ONE item `in_progress` (the step you are doing now), the rest `pending`. Keep the list in step, and mark each item `completed` immediately after its own verification step. Skip this only for genuinely single-step work.";
const TODO_STALE_TEXT =
  "TODO GUARD — the todo panel is behind the work: several material steps have run since the list was last written. Rewrite it now with `todowrite`: mark finished items `completed`, exactly ONE current item `in_progress`, and add any newly discovered step as `pending`. A stale list is worse than no list.";
const TODO_INVALID_TEXT =
  "TODO GUARD — the todo list has more than one `in_progress` item. Keep exactly ONE item `in_progress` (the step actually being worked now); mark the others `pending` or `completed` in the next `todowrite` call so the panel reflects real progress.";
const TODO_NOCURRENT_TEXT =
  "TODO GUARD — the todo list has open items but NO `in_progress` item, so the panel cannot show what is being worked now. Rewrite it with `todowrite`: mark the step you are actually on `in_progress`, keep the rest `pending` (or `completed`), and never leave the list with zero currents while work remains.";
const TODO_CLOSE_TEXT =
  "TODO GUARD — the context is at a wrap-up band but the todo list still has open items. Before you checkpoint/report, close the list with `todowrite`: mark every finished item `completed` and leave only genuinely unfinished work `pending`/`in_progress` (with the blocker named). Do not hand back a task with completed work still shown as open.";

const TODO_TEXTS = Object.freeze({
  missing: TODO_USE_TEXT,
  stale: TODO_STALE_TEXT,
  invalid: TODO_INVALID_TEXT,
  nocurrent: TODO_NOCURRENT_TEXT,
  close: TODO_CLOSE_TEXT,
});

const AGY_TODO_USE_TEXT =
  "TODO GUARD — this is multi-step work but no checklist has been written. Create it now with `update_steps`: one item per discrete step, exactly ONE item `in_progress` (the step you are doing now), the rest `pending`. Keep the list in step, and mark each item `done` immediately after its own verification step. Skip this only for genuinely single-step work.";
const AGY_TODO_STALE_TEXT =
  "TODO GUARD — the checklist is behind the work: several material steps have run since it was last written. Rewrite it now with `update_steps`: mark finished items `done`, exactly ONE current item `in_progress`, and add any newly discovered step as `pending`. A stale list is worse than no list.";
const AGY_TODO_INVALID_TEXT =
  "TODO GUARD — the checklist has more than one `in_progress` item. Keep exactly ONE item `in_progress` (the step actually being worked now); mark the others `pending` or `done` in the next `update_steps` call so the checklist reflects real progress.";
const AGY_TODO_NOCURRENT_TEXT =
  "TODO GUARD — the checklist has open items but NO `in_progress` item, so it cannot show what is being worked now. Rewrite it with `update_steps`: mark the step you are actually on `in_progress`, keep the rest `pending` (or `done`), and never leave the list with zero currents while work remains.";
const AGY_TODO_CLOSE_TEXT =
  "TODO GUARD — the context is at a wrap-up band but the checklist still has open items. Before you checkpoint/report, close the list with `update_steps`: mark every finished item `done` and leave only genuinely unfinished work `pending`/`in_progress` (with the blocker named). Do not hand back a task with completed work still shown as open.";

const AGY_TODO_TEXTS = Object.freeze({
  missing: AGY_TODO_USE_TEXT,
  stale: AGY_TODO_STALE_TEXT,
  invalid: AGY_TODO_INVALID_TEXT,
  nocurrent: AGY_TODO_NOCURRENT_TEXT,
  close: AGY_TODO_CLOSE_TEXT,
});

const TODO_STATUSES = new Set(["pending", "in_progress", "completed", "cancelled"]);
const AGY_TODO_STATUS_MAP = Object.freeze({
  done: "completed",
  skipped: "cancelled",
  failed: "cancelled",
});

/* Normalize a `todowrite` / `update_steps` payload. Returns null for a shape
 * that is not a list (never inventing a list from garbage); an empty array is
 * a deliberate clear. */
function normalizeTodos(value) {
  if (!Array.isArray(value)) return null;
  return value
    .filter((t) => t && typeof t === "object")
    .map((t) => {
      const rawStatus = String(t.status || "");
      const mapped = AGY_TODO_STATUS_MAP[rawStatus] || rawStatus;
      return {
        content: String(t.content ?? t.text ?? t.title ?? "").trim(),
        status: TODO_STATUSES.has(mapped) ? mapped : "pending",
        priority: t.priority ?? null,
      };
    })
    .filter((t) => t.content.length > 0);
}

/* Record a `todowrite` or `update_steps` call. Also called for an intentional
 * empty list (a clear). Returns counts the plugin logs; nothing here can fail a
 * tool call. */
function noteTodoWrite(state, args) {
  const list = normalizeTodos(args?.todos ?? args?.steps);
  if (list === null) return { recorded: false, count: 0, inProgress: 0, open: 0 };
  state.todos = list;
  state.todoUsed = true;
  state.todoUpdatedAtCalls = state.materialCalls || 0;
  state.todoPending = null;
  state.todoCloseFlagged = false;
  return {
    recorded: true,
    count: list.length,
    inProgress: list.filter((t) => t.status === "in_progress").length,
    open: list.filter((t) => t.status === "pending" || t.status === "in_progress").length,
  };
}

/* Decide whether a todo nudge should ride the next request. Called once per
 * orchestrator turn (a new assistant message), after tool calls for the previous
 * turn have run. Re-arms are bounded so a model that ignores the nudge is
 * reminded again only after real further work, never on every turn. */
function armTodoNudge(state, thresholds, band) {
  const cfg = thresholds?.todo || DEFAULT_TODO;
  const useAfter = Number.isFinite(cfg.use_after_calls) ? cfg.use_after_calls : DEFAULT_TODO.use_after_calls;
  const staleAfter = Number.isFinite(cfg.stale_after_calls) ? cfg.stale_after_calls : DEFAULT_TODO.stale_after_calls;
  const calls = state.materialCalls || 0;

  // Nudges only ride when the runtime exposes the tool they name. A project
  // that explicitly disables `experimental.todo` has no `todowrite`; nudging
  // into it would be noise the model cannot satisfy.
  if (thresholds?.todo && thresholds.todo.enabled === false) {
    state.todoPending = null;
    return null;
  }

  if (!state.todoUsed) {
    // Re-arm after another full `useAfter` window of material work, so a model
    // that skipped the first nudge is reminded again rather than left empty.
    if (
      calls >= useAfter &&
      (state.todoMissingFlaggedAt < 0 || calls - state.todoMissingFlaggedAt >= useAfter)
    ) {
      state.todoMissingFlaggedAt = calls;
      state.todoPending = "missing";
    }
    return state.todoPending;
  }

  const list = Array.isArray(state.todos) ? state.todos : [];
  const open = list.filter((t) => t.status === "pending" || t.status === "in_progress").length;
  const inProgress = list.filter((t) => t.status === "in_progress").length;

  // An invalid list (two currents) is the strongest signal: the panel is lying.
  if (
    inProgress > 1 &&
    (state.todoInvalidFlaggedAt < 0 || calls - state.todoInvalidFlaggedAt >= staleAfter)
  ) {
    state.todoInvalidFlaggedAt = calls;
    state.todoPending = "invalid";
    return state.todoPending;
  }

  // A list with work left but no current step is the mirror of the invalid
  // case: the panel shows activity that is not happening. Flag it just as hard,
  // re-armed per stale window so a model that ignores it is reminded only after
  // real further work.
  if (
    inProgress === 0 &&
    open > 0 &&
    (state.todoNoCurrentFlaggedAt < 0 || calls - state.todoNoCurrentFlaggedAt >= staleAfter)
  ) {
    state.todoNoCurrentFlaggedAt = calls;
    state.todoPending = "nocurrent";
    return state.todoPending;
  }

  // Wrap-up closure: the model is approaching a checkpoint/report boundary and
  // still shows open items. Flag once per list revision (any todowrite resets).
  if (bandRank(band) >= BAND_RANK.checkpoint && open > 0 && !state.todoCloseFlagged) {
    state.todoCloseFlagged = true;
    state.todoPending = "close";
    return state.todoPending;
  }

  // Staleness: real work ran since the last rewrite. Re-arm per stale window.
  if (
    calls - (state.todoUpdatedAtCalls || 0) >= staleAfter &&
    (state.todoStaleFlaggedAt < 0 || calls - state.todoStaleFlaggedAt >= staleAfter)
  ) {
    state.todoStaleFlaggedAt = calls;
    state.todoPending = "stale";
  }
  return state.todoPending;
}

/* One JSON object per line — the Phase B telemetry substrate, read without a
 * sqlite dependency. `ts` leads so a plain `sort` works. */
function formatGuardEvent(event) {
  return JSON.stringify({ ts: new Date().toISOString(), ...event }) + "\n";
}

/* ---------------------------------------------------------------- location
 *
 * V2 loads a plugin instance per *location* (project directory), and the runtime
 * routes a session's events to the instance that owns that session's location.
 * A session whose location has no plugins falls back to the service's default
 * instance, so an instance CAN receive events for a checkout that is not its own
 * — measured 2026-10-16: a session rooted in `agent-harness` (no plugins) was
 * leased and guard-logged inside `PublicVirtualLibrary` by LibraryOS's instance.
 * Every per-session write must therefore confirm ownership first.
 *
 * Pure so the decision is unit-testable and can never drift from the plugin. */

/* Slash form, no trailing slash (a lone "/" stays "/"). */
function normalizeRootPath(p) {
  const s = String(p == null ? "" : p).replace(/\\/g, "/").replace(/\/+$/, "").replace(/\/\.$/, "");
  return s === "" ? "" : s;
}

/* Does an instance rooted at `root` own an event whose location is `eventDir`?
 * An unknown location (missing/empty) is owned — a real event is never dropped
 * on a gap in the envelope. Windows paths compare case-insensitively. */
function ownsLocation(root, eventDir) {
  if (typeof eventDir !== "string" || eventDir.length === 0) return true;
  const a = normalizeRootPath(root);
  const b = normalizeRootPath(eventDir);
  if (!a || !b) return true;
  if (a === b) return true;
  return /^[a-z]:\//i.test(a) && a.toLowerCase() === b.toLowerCase();
}

// ------------------------------------------------------- branch-switch guard
/* A shared checkout's HEAD can be moved out from under a running session by
 * another primary session in the SAME tree (`git checkout <branch>` /
 * `git switch`). The session that was mid-task then commits and pushes on the
 * wrong branch. LibraryOS 2026-09-18: session A's `docs/f-239-record-landing`
 * was replaced by session B's `git checkout main`, and A's later bare
 * `git commit` + `git push` landed directly on main. The plugin blocks a branch
 * switch while another LIVE primary lease shares this checkout, forcing the
 * second session to isolate (`backlog worktree <id> --open`) first.
 *
 * `branchSwitch` is the pure parser; the plugin owns the lease census and the
 * throw. It scans only COMMAND POSITION git (never an argument to echo/grep)
 * and treats any `--` as a path restore (`git checkout -- <paths>`), so the
 * everyday file-restore forms never false-positive. It is deliberately
 * conservative: a single positional without `--` (`git checkout main`,
 * `git checkout .`) is treated as a HEAD move, because in a two-session tree
 * even an in-place restore is a collision worth isolating for. */
const GIT_WRAPPERS = new Set(["sudo", "env", "nohup", "time", "command", "exec"]);

/* Flags whose presence makes `git checkout` a branch/HEAD move rather than a
 * path restore. `-` is `git checkout -` (switch to the previous branch). */
const BRANCH_CHECKOUT_FLAGS = new Set([
  "-b",
  "-B",
  "--orphan",
  "--detach",
  "--track",
  "-t",
  "--guess",
  "--no-guess",
  "-",
]);

/* `git checkout` flags that select working-tree PATHS/hunks/conflict sides, not a
 * branch. `--ours`/`--theirs`/`--conflict` resolve a conflict in named files and
 * `-p`/`--patch` selects hunks, so any of them makes the command a path restore
 * and can never move HEAD. (`-m`/`--merge` are NOT here: they can accompany a
 * real branch switch, so they stay conservative.) The F-316 false positive:
 * `git checkout --ours BACKLOG.md` was blocked as "a branch switch to
 * `BACKLOG.md`". */
const PATH_CHECKOUT_FLAGS = new Set(["--ours", "--theirs", "--conflict", "-p", "--patch"]);

const GIT_GLOBAL_WITH_ARG = new Set(["-C", "-c", "--git-dir", "--work-tree", "--namespace", "--exec-path"]);

function tokenize(segment) {
  const tokens = [];
  const re = /"((?:\\.|[^"\\])*)"|'([^']*)'|([^\s]+)/g;
  let m;
  while ((m = re.exec(String(segment || "")))) tokens.push(m[1] ?? m[2] ?? m[3]);
  return tokens;
}

function isRedirection(token) {
  return /^\d*[<>]/.test(token) || token === "&>" || token === ">&";
}

function basename(token) {
  const parts = String(token || "").split(/[\\/]/);
  return parts[parts.length - 1];
}

/* The raw value of a repo-selecting global option (`-C <path>`, `--git-dir[=]`,
 * `--work-tree[=]`), or null. Kept pure: the caller resolves it against the
 * command cwd and classifies the enclosing checkout (a `--git-dir` pointing at a
 * `.git` directory resolves to its repo root when the classifier walks up). */
function gitRepoSelector(tokens, at) {
  const t = tokens[at];
  if (t === "-C" || t === "--work-tree" || t === "--git-dir") return tokens[at + 1] || null;
  const eq = /^--(git-dir|work-tree)=(.*)$/.exec(t);
  return eq ? eq[2] || null : null;
}

/* The git subcommand in command position of one shell segment, or null. Env
 * assignments and the common wrappers (`sudo git ...`) are skipped. Global
 * options (`-C`, `--git-dir`, `--work-tree`, ...) are stepped over to find the
 * subcommand, but the repo selector is captured as `target` so the caller can
 * classify the checkout the command actually writes to (a `git -C <main>` from
 * an unrelated cwd must not escape the guard). */
function gitSubcommand(tokens) {
  let i = 0;
  while (i < tokens.length) {
    const base = basename(tokens[i]);
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[i]) || GIT_WRAPPERS.has(base)) {
      i++;
      continue;
    }
    break;
  }
  if (i >= tokens.length || basename(tokens[i]) !== "git") return null;
  let j = i + 1;
  let target = null;
  while (j < tokens.length) {
    const t = tokens[j];
    if (GIT_GLOBAL_WITH_ARG.has(t)) {
      const sel = gitRepoSelector(tokens, j);
      if (sel && !target) target = sel;
      j += 2;
      continue;
    }
    if (/^--(git-dir|work-tree|namespace|exec-path)=/.test(t)) {
      const sel = gitRepoSelector(tokens, j);
      if (sel && !target) target = sel;
      j += 1;
      continue;
    }
    if (t.startsWith("-")) {
      j += 1;
      continue;
    }
    return { subcommand: t, args: tokens.slice(j + 1), target };
  }
  return null;
}

function firstPositional(args) {
  for (const a of args) {
    if (a === "-") return "-";
    if (a.startsWith("-") || isRedirection(a)) continue;
    return a;
  }
  return null;
}

/* { ref } when the shell command moves the checked-out branch, else null. */
function branchSwitch(command) {
  for (const segment of String(command || "").split(/\r?\n|&&|\|\||;|\|/)) {
    const found = gitSubcommand(tokenize(segment));
    if (!found) continue;
    const { subcommand, args } = found;
    if (subcommand === "switch") return { ref: firstPositional(args) };
    if (subcommand !== "checkout") continue;
    if (args.includes("--")) continue; // `... -- <path>` is a restore
    // Conflict resolution / hunk selection always names working-tree paths
    // (`--conflict=<mode>` too), so it can never move HEAD.
    if (args.some((a) => PATH_CHECKOUT_FLAGS.has(a) || /^--conflict(=|$)/.test(a))) continue;
    if (args.some((a) => BRANCH_CHECKOUT_FLAGS.has(a))) return { ref: firstPositional(args) };
    const positionals = args.filter((a) => !a.startsWith("-") && !isRedirection(a));
    if (positionals.length !== 1) continue; // 0 args lists status; 2+ is `<tree> <path>`
    const only = positionals[0];
    // `.`/`..`/`./x` are unambiguously paths, never branch names.
    if (only === "." || only === ".." || only.startsWith("./") || only.startsWith("../")) continue;
    return { ref: only };
  }
  return null;
}

/* The error the plugin throws to abort the switch. Names the branch and the
 * other live sessions so the fix (isolate) is mechanical. */
function branchSwitchText(ref, others) {
  const target = ref ? `\`${ref}\`` : "another branch";
  const who =
    Array.isArray(others) && others.length
      ? others.map((s) => `\`${s}\``).join(", ")
      : "another primary session";
  return `SESSION GUARD — blocked a branch switch to ${target}: ${who} is live in the same checkout. Two primary sessions must not share one working tree — the switch would move HEAD under the other session, which could then commit/push on the wrong branch (the 2026-09-18 direct-push-to-main incident). Fix it one of two ways. (1) To switch branches, isolate first: run \`backlog worktree <feature-id> --open\` from the MAIN tree, then work in that worktree — or let the other session finish. (2) If you only meant to restore a working-tree file (not switch branches), this was a false alarm: re-run it as \`git restore <path>\` or \`git checkout -- <path>\` (the \`--\` form) and it will pass. The switch was NOT executed.`;
}

// ------------------------------------------------------- main-checkout guard
/* `main` is board + shippable code only: every feature works in its own linked
 * worktree, so a session rooted in the shared main checkout must isolate BEFORE
 * it changes code. F-278 (LibraryOS 2026-09-22) was the counter-example: the
 * change was implemented straight into `main`, then `finalize` refused on `main`
 * and the branch switch that would have isolated it was blocked by the
 * branch-switch guard while other live sessions shared the tree — the work was
 * stranded. This classifier is the preventive half: the plugin resolves the
 * target + worktree roots (IO) and throws when a code change or git mutation is
 * aimed at the main checkout.
 *
 * "Code" excludes the harness's own metadata (`.agents/`, `.serve/`, `.git/`,
 * `node_modules/`) and human docs (Markdown/text), so checkpoint / handoff /
 * QA-plan / CHANGELOG maintenance on `main` stays allowed — only source, test,
 * and config edits require a worktree. Pure, so it is unit-testable. */
const NON_CODE_SEGMENTS = new Set([".agents", ".serve", ".git", "node_modules"]);
const NON_CODE_EXT = new Set([".md", ".mdx", ".txt", ".rst"]);
const NON_CODE_BASENAMES = new Set(["BACKLOG.md", "README.md", "CHANGELOG.md"]);

function isCodePath(filePath) {
  const p = String(filePath || "").replace(/\\/g, "/");
  if (!p) return false;
  const segments = p.split("/").filter(Boolean);
  if (segments.some((s) => NON_CODE_SEGMENTS.has(s))) return false;
  const base = segments[segments.length - 1] || "";
  if (NON_CODE_BASENAMES.has(base)) return false;
  const dot = base.lastIndexOf(".");
  const ext = dot > 0 ? base.slice(dot).toLowerCase() : "";
  return !NON_CODE_EXT.has(ext);
}

/* Git subcommands that write content or history into the current checkout.
 * Read-only git (`status`/`fetch`/`log`/`diff`/`show`) and `worktree add` (the
 * isolation primitive itself) are deliberately absent, so a session on `main`
 * can still inspect and isolate. HEAD moves (`checkout`/`switch`) are owned by
 * the branch-switch guard, so they are left out here to keep one rule per
 * failure mode. */
const GIT_MUTATIONS = new Set([
  "add", "commit", "push", "apply", "am", "merge", "rebase",
  "cherry-pick", "revert", "reset", "clean", "rm", "mv", "stash",
]);

/* `GIT_MUTATIONS` subcommands that also have a read-only form. `git stash list`
 * / `git stash show` only read the stash — `stash` is in the set for push/pop/
 * drop, but the inspection shape must not read as a main-checkout mutation
 * (measured: `git stash list` blocked as "a command that mutates this
 * checkout"). The value is the set of read-only first positionals; a bare
 * `git stash` (push) or an unknown subcommand stays a mutation (conservative). */
const GIT_READONLY_FORMS = { stash: new Set(["list", "show"]) };

function isReadOnlyGitForm(subcommand, args) {
  const ro = GIT_READONLY_FORMS[subcommand];
  if (!ro) return false;
  const first = (args || []).find((a) => !a.startsWith("-"));
  return !!first && ro.has(first);
}

/* A redirect target that never lands in the working tree: discard/stdio, the
 * OS temp dirs, and the gitignored `.serve/` runtime container. */
function isAllowedWriteTarget(target) {
  const s = String(target || "").replace(/^["']|["']$/g, "");
  if (s === "/dev/null" || s === "/dev/stdout" || s === "/dev/stderr") return true;
  if (/^\/dev\/fd\//.test(s)) return true;
  if (/^\/(tmp|var\/tmp)\//.test(s)) return true;
  if (/(^|\/)\.serve\//.test(s)) return true;
  return false;
}

/* Drop single/double quoted substrings before scanning for redirections, so a
 * literal `->` or `>` inside an echo/grep argument is never read as a file
 * write. */
function stripQuoted(text) {
  return String(text || "").replace(/"(?:\\.|[^"\\])*"|'(?:[^']*)'/g, " ");
}

/* Git subcommands whose positional args are path operands (`git add <paths>`),
 * as opposed to history ops that name no paths (`git push`, `git rebase`). For
 * `commit`/`reset` only post-`--` args are pathspecs; a bare trailing arg is
 * ambiguous and stays pathless (conservative). */
const GIT_PATHSPEC_SUBCOMMANDS = new Set(["add", "rm", "mv", "apply"]);

/* Flags that consume the NEXT token as their value, so it must not be mistaken
 * for a pathspec (`git commit -m "docs: fix"`). */
const GIT_VALUE_FLAGS = new Set([
  "-m", "--message", "-F", "--file", "--author", "--date", "--reuse-message",
  "-c", "-C", "--fixup", "--squash", "--template", "--pathspec-from-file",
  "--exclude", "--chmod", "--src-prefix", "--dst-prefix", "--directory",
  "--trailer", "--cleanup",
]);

/* The explicit pathspecs named by one git mutation. Empty means the op carries
 * no static path info (a whole-index `commit`, a `push`, a `rebase`) and the
 * caller must resolve the affected paths at runtime. */
function gitPathspecs(subcommand, args) {
  const out = [];
  let afterDash = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (afterDash) {
      out.push(a);
      continue;
    }
    if (a === "--") {
      afterDash = true;
      continue;
    }
    if (a.startsWith("-")) {
      if (GIT_VALUE_FLAGS.has(a)) i += 1;
      continue;
    }
    const partial = (subcommand === "commit" || subcommand === "reset") && (a.includes("/") || a.startsWith("."));
    if (GIT_PATHSPEC_SUBCOMMANDS.has(subcommand) || partial) out.push(a);
  }
  return out;
}

/* The non-git content mutators (`sed -i`, `perl -i`, `patch`, `tee`, redirect)
 * whose target path is named in the command, now resolved against `isCodePath`
 * so an in-place edit to a docs/metadata file does not read as code. */
function contentCodeMutation(tokens, cmd) {
  const head = tokens.find((t) => !isRedirection(t) && !/^[A-Za-z_][A-Za-z0-9_]*=/.test(t));
  if (head) {
    const base = basename(head);
    const rest = tokens.slice(tokens.indexOf(head) + 1);
    const operands = rest.filter((t) => !t.startsWith("-"));
    // The FILE operand is the last positional (`sed [opts] script file`,
    // `perl [opts] code file`); a script-only invocation stays conservative.
    const target = operands[operands.length - 1];
    if (base === "sed" && rest.some((t) => /^-i/.test(t)) && (!target || isCodePath(target))) return true;
    if (base === "perl" && rest.some((t) => /^-[^\s]*i/.test(t)) && (!target || isCodePath(target))) return true;
    if (base === "patch") return true;
    if (base === "tee") {
      const teeTarget = rest.find((t) => !t.startsWith("-"));
      if (teeTarget && !isAllowedWriteTarget(teeTarget) && isCodePath(teeTarget)) return true;
    }
  }
  // A redirect into the tree is conservative code regardless of extension: it
  // is a build/command output, not the board/docs maintenance carve-out.
  // The lookbehind skips a `>` that is part of an arrow (`=>`) or comparison
  // (`>=`) — a JS one-liner passed through `npx tsx -e` was read as a redirect.
  // The target class stops at shell metacharacters so `2>/dev/null)` and
  // `>/dev/null;` resolve to the allowed `/dev/null`, not `/dev/null)`.
  const redir = /(?<![=<>!-])>>?\s*([^\s;&|(){}<>'"]+)/g;
  let m;
  while ((m = redir.exec(stripQuoted(cmd)))) {
    if (!isAllowedWriteTarget(m[1])) return true;
  }
  return false;
}

/* Structured view of a shell command: whether it writes source/config content,
 * and every git mutation with its explicit pathspecs + effective repo selector.
 * The plugin refines the pathless git ops (whole-index `commit`/`push`) against
 * the live index; the pure predicate below treats them conservatively. */
/* Split one shell command into segments on UNQUOTED `;`, `&&`, `||`, `|`, or a
 * newline. A naive `.split(/[|;]/)` tears a quoted regex apart, so a grep whose
 * pattern contains `|git add|` fabricates a `git add` mutation (measured:
 * `grep -nE "function |commit|git add|archive" scripts/finalize.js` was blocked
 * as "a command that mutates this checkout"). Quote state is tracked so an
 * operator inside `"…"`/`'…'` is never a separator. */
function splitSegments(cmd) {
  const segments = [];
  let buf = "";
  let quote = null;
  const s = String(cmd || "");
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (quote) {
      buf += ch;
      if (quote === '"' && ch === "\\" && i + 1 < s.length) buf += s[++i];
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      buf += ch;
      continue;
    }
    if (ch === "\n" || ch === "\r") {
      segments.push(buf);
      buf = "";
      continue;
    }
    if (ch === ";") {
      segments.push(buf);
      buf = "";
      continue;
    }
    if (ch === "|") {
      segments.push(buf);
      buf = "";
      if (s[i + 1] === "|") i += 1;
      continue;
    }
    if (ch === "&" && s[i + 1] === "&") {
      segments.push(buf);
      buf = "";
      i += 1;
      continue;
    }
    buf += ch;
  }
  segments.push(buf);
  return segments;
}

function classifyCommand(command) {
  const cmd = String(command || "");
  const result = { contentCode: false, gitOps: [] };
  if (!cmd) return result;
  for (const segment of splitSegments(cmd)) {
    const tokens = tokenize(segment);
    const found = gitSubcommand(tokens);
    if (found && GIT_MUTATIONS.has(found.subcommand) && !isReadOnlyGitForm(found.subcommand, found.args)) {
      const paths = gitPathspecs(found.subcommand, found.args);
      result.gitOps.push({
        subcommand: found.subcommand,
        args: found.args,
        paths,
        target: found.target,
        pathless: paths.length === 0,
      });
    }
    if (!result.contentCode && contentCodeMutation(tokens, segment)) result.contentCode = true;
  }
  return result;
}

/* True when a shell command writes source/config content or git history in the
 * current checkout. A git op whose explicit pathspecs are ALL non-code (e.g.
 * `git add .agents/handoffs/F-1.md BACKLOG.md`) does NOT match — the docs
 * maintenance carve-out. A pathless op (`git commit`, `git push`) stays
 * conservatively true here; the plugin resolves it against the index. Narrow by
 * design: the board CLI, test runs, `gh`, and read-only git never match. */
function isCodeMutationCommand(command) {
  const { contentCode, gitOps } = classifyCommand(command);
  return (
    contentCode ||
    gitOps.some((op) => op.pathless || op.paths.some((p) => isCodePath(p)))
  );
}

/* `pkill -f <pat>` (or `--full`) matches each process's FULL command line —
 * which includes the `bash -c '<command>'` shell that pkill itself runs in — so
 * a pattern that also appears in its own command text SIGTERMs the agent's own
 * shell and interrupts the turn (measured twice in one session, 2026-10-16;
 * once it also killed the shared opencode service). Returns the self-matching
 * pattern, or null. `pkill <name>` (no `-f`) matches only the short process
 * name and is unaffected. */
function shellSelfKill(command) {
  const cmd = String(command || "");
  if (!/\bpkill\b/.test(cmd)) return null;
  for (const segment of cmd.split(/\r?\n|&&|\|\||;|\|/)) {
    if (!/\bpkill\b/.test(segment)) continue;
    const rest = segment.slice(segment.search(/\bpkill\b/));
    if (!/(^|\s)(?:-f|--full)(?:\s|=)/.test(rest)) continue;
    const m = rest.match(/(?:-f|--full)(?:=|\s+)(?:"([^"]*)"|'([^']*)'|(\S+))/);
    const raw = m ? m[1] ?? m[2] ?? m[3] ?? "" : "";
    if (!raw) continue;
    let hit;
    try {
      hit = new RegExp(raw).test(cmd);
    } catch {
      hit = cmd.includes(raw);
    }
    if (hit) return raw;
  }
  return null;
}

const SELFKILL_TEXT = (pat) =>
  `\`pkill -f\` matches the FULL command line of every process, including the ` +
  `\`bash -c\` shell running it — so the pattern \`${pat}\` also matches this very ` +
  `command and would SIGTERM your own shell (the turn dies mid-step). Kill by the ` +
  `recorded PID instead (\`kill <pid>\`), or write the pattern so it cannot match ` +
  `its own line (e.g. \`port 4[7]44\`). \`pkill <name>\` (no \`-f\`) is unaffected.`;

/* The harness source checkout dogfooding its own guard (`agent-harness dogfood`)
 * keeps editing `templates/**` on main — its normal workflow — so the
 * main-checkout block is skipped there. The IO probe is injected so the core
 * stays pure: the plugin passes a real `fs.existsSync`; tests pass a stub. A
 * missing/broken probe never disables the guard. */
const DOGFOOD_MARKER = ".harness-dogfood";
function mainEditGuardEnabled(markerPath, exists) {
  if (!markerPath || typeof exists !== "function") return true;
  try {
    if (exists(markerPath)) return false;
  } catch {
    /* a broken probe must never disable the guard */
  }
  return true;
}

/* The error the plugin throws to abort a code change aimed at the main
 * checkout. Names the target and the fix (isolate) so recovery is mechanical.
 * When the feature id is known, the exact command is printed — the F-291 recon
 * showed a bare error sends the agent hunting for the right invocation. */
function mainEditText(kind, target, feature, opts) {
  const isAgy = normalizeRuntime(opts) === "agy";
  const what = kind === "bash" ? "a command that mutates this checkout" : `an edit to \`${target}\``;
  const noun = kind === "bash" ? "command" : "edit";
  const cmd = feature
    ? `\`node scripts/backlog.js worktree ${feature}\``
    : "`node scripts/backlog.js worktree <id>`";
  const idNote = feature
    ? `isolate \`${feature}\` first from the main tree: ${cmd}`
    : `isolate FIRST from the main tree: ${cmd} (a human starting the worktree at a terminal adds \`--open\`)`;
  // F-12: a target in ANOTHER project's main checkout (e.g. a project session
  // editing the harness `templates/`) cannot be fixed by isolating THIS session —
  // worktree isolation is per-repo. Name the cross-repo route instead of the
  // misleading "isolate here" advice.
  const cliName = isAgy ? "agy" : "opencode";
  const worktreeContract = isAgy
    ? "use `git -C <worktree>` and explicit worktree paths"
    : "set `workdir` to it";
  const crossRepoNote = opts && opts.crossRepo
    ? ` This path belongs to a DIFFERENT checkout than this session (a harness-owned file?): worktree isolation cannot cross repos. Fix it from a session rooted in that checkout — for the harness, start ${cliName} in \`~/develop/agent-harness\` and edit \`templates/\` there — then re-deploy with \`agent-harness update <this-project>\`.`
    : "";
  return `SESSION GUARD — blocked ${what}: this session is in the shared MAIN checkout, where code + git history are off-limits before isolation (the F-278 shape: work done on main cannot be finalized — \`finalize\` refuses on main and the branch switch is blocked while other sessions share the tree). ${idNote}, then make the change inside that worktree (${worktreeContract}). Only board/.agents/docs maintenance is allowed on main.${crossRepoNote} The ${noun} was NOT executed.`;
}

// ------------------------------------------- tool-choice & read-hygiene guard
/* Advisory (never blocking) steering for the highest-volume avoidable habits
 * measured over the 2026-09-16 → 09-29 WSL sessions: shell file-inspection where
 * the dedicated tools exist, whole-tree output dumps, and re-reading files that
 * are already in context. Every text is CONSTANT so the tail stays byte-stable;
 * the plugin arms each notice at most once per session and clears it after the
 * next injected request (`clearOneShot`). */

/* Shell heads the dedicated Read/Grep/Glob tools cover better. Matched in
 * COMMAND POSITION only, and only when the command has no pipe/redirect (a
 * pipeline is real shell work). `sed`/`awk` are included for the ranged-read
 * shape but excluded when `-i` makes them an in-place edit — that path belongs to
 * the main-checkout classifier. */
const SHELL_INSPECT_TOOLS = new Set([
  "cat", "ls", "find", "grep", "rg", "egrep", "fgrep", "head", "tail",
  "wc", "stat", "file", "more", "less", "tree", "sed", "awk",
]);
const SHELL_WRAPPERS = new Set(["sudo", "command", "env", "nohup", "time", "exec"]);

/* The command-position program + its args in one shell segment, skipping env
 * assignments and common wrappers (`sudo cat ...`). Null when the segment is
 * empty or only wrappers. */
function commandHead(tokens) {
  let i = 0;
  while (i < tokens.length) {
    const t = tokens[i];
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(t) || SHELL_WRAPPERS.has(basename(t))) {
      i++;
      continue;
    }
    break;
  }
  return i < tokens.length ? { head: basename(tokens[i]), args: tokens.slice(i + 1) } : null;
}

/* The inspection head (`cat`, `grep`, …) when the FIRST command of a command
 * line is a read-only shell inspection the dedicated tools cover, else null. The
 * first shell segment is what matters: `grep -rn foo lib/ 2>/dev/null` and
 * `ls -la | head` are still a shell inspection of the tree (the downstream pipe/
 * redirect is output shaping), while `git log | grep x` is not (grep is a filter,
 * not the command). A trailing redirect on the first segment is ignored. */
function inspectCommand(command) {
  const cmd = String(command || "");
  if (!cmd) return null;
  const first = cmd.split(/\r?\n|&&|\|\||;|\|/)[0];
  const found = commandHead(tokenize(first).filter((t) => !isRedirection(t)));
  if (!found || !SHELL_INSPECT_TOOLS.has(found.head)) return null;
  if ((found.head === "sed" || found.head === "awk") && found.args.some((a) => /^-i/.test(a))) return null;
  return found.head;
}

/* Rewrite a single leading `cd <path> && rest` into an explicit bash `workdir`,
 * so the tree is carried by the tool's cwd parameter instead of a shell `cd`
 * (the WSL `cd`-chaining habit — 2,981 calls / 388 sessions). Only the
 * unambiguous shape is transformed: exactly one `cd <literal-path> &&` prefix and
 * no other `cd` in the remainder. A dynamic path (`$VAR`, backticks, `-`) or an
 * explicit `workdir` already present is left untouched. */
function rerootBash(command) {
  const cmd = String(command || "");
  const m = cmd.match(/^\s*cd\s+("[^"]*"|'[^']*'|[^\s&;|]+)\s*&&\s*([\s\S]+)$/);
  if (!m) return null;
  let dir = m[1];
  if ((dir.startsWith('"') && dir.endsWith('"')) || (dir.startsWith("'") && dir.endsWith("'"))) {
    dir = dir.slice(1, -1);
  }
  const rest = m[2];
  if (!dir || dir === "-" || /[$`]/.test(dir)) return null;
  // Only a tree-anchored path is safe to lift into `workdir`: a relative `cd sub`
  // resolves against the current cwd, which the tool cannot reproduce from the
  // launch directory alone.
  if (!/^(?:~\/|\/|[A-Za-z]:[\\/]|\\\\)/.test(dir)) return null;
  if (/(^|[^A-Za-z0-9_])cd\s/.test(rest)) return null; // a second cd changes semantics
  return { workdir: dir, command: rest };
}

/* Pathological whole-tree scans that dump unbounded output. Narrow on purpose —
 * a bare `git diff`/`git status` is legitimate, so only `find` rooted at the
 * filesystem and `ls -R` are flagged. */
function dumpCommand(command) {
  for (const segment of String(command || "").split(/\r?\n|&&|\|\||;|\|/)) {
    const found = commandHead(tokenize(segment).filter((t) => !isRedirection(t)));
    if (!found) continue;
    if (found.head === "find") {
      const root = found.args.find((a) => !a.startsWith("-"));
      if (root === "/" || /^\/(?:mnt|home|usr|etc|var|opt|srv|root)(?:\/|$)/.test(root || "")) return "find";
    }
    if (found.head === "ls" && found.args.some((a) => /^-.*R/.test(a) || a === "-R")) return "ls";
  }
  return null;
}

const INSPECT_TEXT =
  "TOOL GUARD — read-only shell inspection detected. Use the dedicated tools instead of shell `cat`/`ls`/`grep`/`find`/`sed`: `Read` (targeted with `offset`/`limit`), `Grep`, and `Glob`. They honour the project `.ignore` rules, return bounded output, and keep the transcript small. Reserve the shell for real commands and pipelines.";

const AGY_INSPECT_TEXT =
  "TOOL GUARD — read-only shell inspection detected. Use the dedicated tools instead of shell `cat`/`ls`/`grep`/`find`/`sed`: `read_file` (targeted with `Path`/`StartLine`/`EndLine`) or `npm run search` / `git grep`. They honour the project `.ignore` rules, return bounded output, and keep the transcript small. Reserve the shell for real commands and pipelines.";

/* Structural escalation of INSPECT_TEXT. The 0.1.104 advisory did not move the
 * measured habit (shell file-inspection stayed ~33% of bash two weeks later), so
 * the FIRST pure inspection of each head in a primary session is BLOCKED once,
 * with the dedicated-tool instruction. The caller may opt out for the machine
 * with `AGENT_GUARD_TOOLBLOCK=0`; a downstream filter (`git log | grep`) is not a
 * pure inspection and never blocks. */
function inspectBlockText(head, opts) {
  if (normalizeRuntime(opts) === "agy") {
    return `TOOL BLOCK — \`${head}\` is a read-only shell inspection the dedicated tools already cover; this one is blocked. Retry with \`read_file\` (targeted \`Path\`/\`StartLine\`/\`EndLine\`) or \`npm run search\` / \`git grep\` — they honour the project \`.ignore\`, bound the output, and keep the transcript small. Use the shell only for real commands and pipelines. (Disable this block with \`AGENT_GUARD_TOOLBLOCK=0\`.)`;
  }
  return `TOOL BLOCK — \`${head}\` is a read-only shell inspection the dedicated tools already cover; this one is blocked. Retry with \`Read\` (targeted \`offset\`/\`limit\`), \`Grep\`, or \`Glob\` — they honour the project \`.ignore\`, bound the output, and keep the transcript small. Use the shell only for real commands and pipelines. (Disable this block with \`AGENT_GUARD_TOOLBLOCK=0\`.)`;
}

/* H-23 escalation (2026-10-16): the one-shot block above still left shell
 * file-inspection flat over 2 weeks, so a PURE, single-path `cat <file>` /
 * `ls [<dir>]` is blocked on EVERY occurrence — `Read <file>` / `Glob <dir>` is
 * an exact substitute with no shell semantics to preserve. Deliberately narrow:
 * the whole command must be that one command (no pipe, redirect, `&&`, or `;`),
 * cat takes exactly one path, ls at most one, and `ls -R` (a whole-tree dump) is
 * handled by `dumpCommand` instead. Returns the head ("cat"/"ls") or null. Pure. */
function repeatInspectBlock(command) {
  const cmd = String(command || "").trim();
  if (!cmd) return null;
  // A pipeline/redirect/sequence is real shell work — never hard-block it.
  if (/[|><;&\n]/.test(cmd)) return null;
  const found = commandHead(tokenize(cmd).filter((t) => !isRedirection(t)));
  if (!found) return null;
  if (found.head !== "cat" && found.head !== "ls") return null;
  const positionals = found.args.filter((a) => !a.startsWith("-"));
  if (positionals.length > 1) return null; // `cat a b` / `ls a b` is a multi-target read
  if (found.head === "cat" && positionals.length !== 1) return null; // bare `cat` reads stdin
  if (found.head === "ls" && found.args.some((a) => /^-.*R/.test(a) || a === "--recursive")) return null;
  return found.head;
}

const READ_TEXTS = Object.freeze({
  reread:
    "TOOL GUARD — you already read this file in this session. Do not re-read it whole; it is already in context. Re-read only a specific changed region with `offset`/`limit`, or use `Grep` to locate the needed lines.",
  whole:
    "TOOL GUARD — a large file was read whole. Search first (`Grep`/`Glob`), then read a targeted `offset`/`limit` range — never read a big file blind (`.agents/rulebook.md` §5).",
  missing:
    "TOOL GUARD — that path does not exist (a guessed path). If you meant a session checkpoint, do NOT guess a filename: handoffs are `.agents/handoffs/<feature-id>.md` (named for the FEATURE id — never `next.md`/`pending.md`/`auto.md`), and the supported way to load one is the `checkpoint_resume` tool (or `/resume <feature-id>`). Otherwise `Glob` the real path (e.g. `Glob .agents/handoffs/*.md`) or read `.agents/memory/locations.md` (the canonical locations index) before reading again — never re-hunt or guess.",
});

const AGY_READ_TEXTS = Object.freeze({
  reread:
    "TOOL GUARD — you already read this file in this session. Do not re-read it whole; it is already in context. Re-read only a specific changed region with `read_file` (`Path`/`StartLine`/`EndLine`), or use `npm run search` / `git grep` to locate the needed lines.",
  whole:
    "TOOL GUARD — a large file was read whole. Search first (`npm run search` / `git grep`), then read a targeted `read_file` (`Path`/`StartLine`/`EndLine`) range — never read a big file blind (`.agents/rulebook.md` §5).",
  missing:
    "TOOL GUARD — that path does not exist (a guessed path). If you meant a session checkpoint, do NOT guess a filename: handoffs are `.agents/handoffs/<feature-id>.md` (named for the FEATURE id — never `next.md`/`pending.md`/`auto.md`), and the supported way to load one is `node scripts/checkpoint.js resume --feature <feature-id>`. Otherwise list `.agents/handoffs/` or read `.agents/memory/locations.md` (the canonical locations index) before reading again — never re-hunt or guess.",
});

const DUMP_TEXT =
  "TOOL GUARD — this command scans the whole tree and dumps unbounded output (`find /`, `ls -R`). Bound it: target specific paths, use `Glob`/`git ls-files`, and keep large output out of context.";

// ------------------------------------------------------- wait/poll guard
/* Hand-rolled polling is a measured waste: the 2026-09 LibraryOS recon found 98
 * `sleep` commands + 81 `gh` polls in 30 days (rising on device-heavy days). A
 * blind `sleep N` either wastes minutes or forces another poll; `gh run watch`
 * blocks but never returns a machine summary. The harness ships a real bounded
 * waiter (`npm run wait` / the `wait` tool, and `run-detached.sh --wait` for the
 * device matrix). This advisory names it once per session. Advisory only — a
 * `sleep` inside a legitimate command pipeline is not a poll. */
const WAIT_TEXT =
  "TOOL GUARD — hand-rolled polling detected (`sleep N; grep log`, or `gh run watch`). Blocking in a loop wastes wall-clock and re-bills context per poll. Use the bounded waiter instead: the `wait` tool (or `npm run wait -- --job <record.json>` / `--ci [--commit <sha>]` / `--file <log> --grep <re>` / `--health <url>` / `--port <n>`), and `scripts/qa/mobile-e2e/run-detached.sh --wait` for a device matrix. It returns the moment the condition is met and a terminal status on timeout.";

const AGY_WAIT_TEXT =
  "TOOL GUARD — hand-rolled polling detected (`sleep N; grep log`, or `gh run watch`). Blocking in a loop wastes wall-clock and re-bills context per poll. Use the bounded waiter instead: `node scripts/wait-for.js` (or `npm run wait -- --job <record.json>` / `--ci [--commit <sha>]` / `--file <log> --grep <re>` / `--health <url>` / `--port <n>`), and `scripts/qa/mobile-e2e/run-detached.sh --wait` for a device matrix. It returns the moment the condition is met and a terminal status on timeout.";

/* A `sleep` command that is a poll: a `sleep` segment followed in the SAME
 * command by a log tail/grep or a `gh run watch|view|pr checks`. Pure. */
function pollCommand(command) {
  const cmd = stripQuoted(String(command || ""));
  if (/\bgh\s+run\s+watch\b/.test(cmd)) return "gh-watch";
  if (!/\bsleep\b/.test(cmd)) return null;
  if (/\bgh\s+(run\s+(watch|view)|pr\s+(checks|view))\b/.test(cmd)) return "gh";
  if (/\b(tail|cat|grep|rg|head|sed|awk|less|journalctl)\b/.test(cmd)) return "sleep+log";
  // A bare `sleep N` with no companion read is still a poll when it is the
  // whole first segment (wait-and-pray before re-checking by hand).
  const first = cmd.split(/\r?\n|&&|\|\||;|\|/)[0].trim();
  if (/^sleep\b/.test(first)) return "sleep";
  return null;
}

/* One-shot per session: the first poll-shaped call arms the advisory. */
function notePollCall(state, command) {
  const kind = pollCommand(command);
  if (!kind) return { poll: false, kind: null, firstFlag: false };
  if (state.waitFlagged) return { poll: true, kind, firstFlag: false };
  state.waitFlagged = true;
  state.waitPending = true;
  return { poll: true, kind, firstFlag: true };
}

/* Structural twin of notePollCall: block the FIRST poll of each kind in a
 * primary session (once), naming the bounded waiter. Same opt-out as the
 * inspection block. */
function pollBlockText(kind, opts) {
  if (normalizeRuntime(opts) === "agy") {
    return `TOOL BLOCK — hand-rolled polling (\`${kind}\`) is blocked; it wastes wall-clock and re-bills context per poll. Use the bounded waiter: \`node scripts/wait-for.js\` (or \`npm run wait -- --job <record.json>\` / \`--ci [--commit <sha>]\` / \`--file <log> --grep <re>\` / \`--health <url>\` / \`--port <n>\`), or \`scripts/qa/mobile-e2e/run-detached.sh --wait\` for a device matrix. (Disable this block with \`AGENT_GUARD_TOOLBLOCK=0\`.)`;
  }
  return `TOOL BLOCK — hand-rolled polling (\`${kind}\`) is blocked; it wastes wall-clock and re-bills context per poll. Use the bounded waiter: the \`wait\` tool (or \`npm run wait -- --job <record.json>\` / \`--ci [--commit <sha>]\` / \`--file <log> --grep <re>\` / \`--health <url>\` / \`--port <n>\`), or \`scripts/qa/mobile-e2e/run-detached.sh --wait\` for a device matrix. (Disable this block with \`AGENT_GUARD_TOOLBLOCK=0\`.)`;
}

/* Whether the structural tool blocks are enabled for this machine. */
function toolBlockEnabled(env) {
  return String((env || process.env).AGENT_GUARD_TOOLBLOCK || "") !== "0";
}

const READ_LARGE_BYTES = 20000;

/* Pre-read guard for large `.agents/**` state docs (F-059): the post-hoc
 * "whole file" nudge above is too late — the tokens are already billed. This
 * constant is the threshold the plugin aborts an UNRANGED read at. */
const STATE_DOC_READ_BYTES = outlineLib.DEFAULT_STATE_DOC_BYTES;

/* First read of a path is silent; a second read of the SAME path in one session
 * arms the one-shot re-read nudge. `state.readSeen` is the session's read set. */
function noteReadBefore(state, filePath) {
  const p = String(filePath || "");
  if (!p) return { reread: false, firstFlag: false };
  const reread = state.readSeen.has(p);
  state.readSeen.add(p);
  if (reread && !state.readNotices.has("reread")) {
    state.readNotices.add("reread");
    state.readPending = "reread";
    return { reread: true, firstFlag: true };
  }
  return { reread, firstFlag: false };
}

/* After a read: a failed read arms the guessed-path nudge; a successful
 * whole-file read of a large file arms the whole-file nudge. Each kind fires at
 * most once per session. */
function noteReadAfter(state, args, output, largeBytes = READ_LARGE_BYTES) {
  const failed = !!output?.error || String(output?.status || "") === "error";
  if (failed) {
    if (!state.readNotices.has("missing")) {
      state.readNotices.add("missing");
      state.readPending = "missing";
      return { notice: "missing", firstFlag: true };
    }
    return { notice: null, firstFlag: false };
  }
  const ranged = args?.offset != null || args?.limit != null;
  const bytes = typeof output?.output === "string" ? output.output.length : 0;
  if (!ranged && bytes >= largeBytes && !state.readNotices.has("whole")) {
    state.readNotices.add("whole");
    state.readPending = "whole";
    return { notice: "whole", firstFlag: true };
  }
  return { notice: null, firstFlag: false };
}

/* Clear the one-shot hygiene notices after they have been injected once, so a
 * standing preference does not nag on every later request. */
function clearOneShot(state) {
  state.inspectPending = false;
  state.readPending = null;
  state.dumpPending = false;
  state.editMissPending = false;
  state.gateRerunPending = false;
  state.todoPending = null;
  state.waitPending = false;
  state.personaHintPending = null;
}

// --------------------------------------------------- inspect re-arm (D)
/* The shell-inspection advisory used to fire at most ONCE per session; the recon
 * showed shell inspection still at 31-38% of bash after it shipped, so a single
 * one-shot nudge is not enough. Re-arm it after `inspect_rearm_every` (default
 * 10) FURTHER inspections, or immediately when a DIFFERENT shell head appears
 * (`cat` -> `grep`), so a returning habit gets a fresh, specific reminder without
 * nagging on every call. The text is constant (cache-safe). */
const DEFAULT_INSPECT_REARM_EVERY = 10;

function noteInspect(state, head, rearmEvery) {
  if (!head) return { fire: false, count: state.inspectCount };
  state.inspectCount += 1;
  const every = Number.isFinite(rearmEvery) && rearmEvery > 0 ? rearmEvery : DEFAULT_INSPECT_REARM_EVERY;
  const differentHead = state.inspectLastHead != null && state.inspectLastHead !== head;
  state.inspectLastHead = head;
  const sinceFlag = state.inspectCount - state.inspectFlaggedAt;
  if (state.inspectFlaggedAt === 0 || differentHead || sinceFlag >= every) {
    state.inspectFlaggedAt = state.inspectCount;
    state.inspectPending = true;
    return { fire: true, count: state.inspectCount, differentHead };
  }
  return { fire: false, count: state.inspectCount };
}

// --------------------------------------------------- edit-miss guard (E)
/* A failed `edit`/`write`/`apply_patch` is almost always a guessed or stale
 * path (the recon measured 38 failed edits + 11 failed apply_patch, and a broken
 * `.../.virtualLibrary/...` path was observed live). One-shot advisory: check the
 * locations index / Glob, never re-hunt. Constant text. */
const EDIT_MISS_TEXT =
  "TOOL GUARD — an edit/write targeted a path that does not exist (a guessed or stale path). Check `.agents/memory/locations.md` (the canonical locations index) or use `Glob` to find the real path before editing again — never re-hunt or guess. If the file moved, locate it first, then edit the real path.";

const AGY_EDIT_MISS_TEXT =
  "TOOL GUARD — an edit/write targeted a path that does not exist (a guessed or stale path). Check `.agents/memory/locations.md` (the canonical locations index) or use `npm run search` / `git grep` to find the real path before editing again — never re-hunt or guess. If the file moved, locate it first, then edit the real path.";

function noteEditAfter(state, failed) {
  if (!failed) return { firstFlag: false };
  if (state.editMissFlagged) return { firstFlag: false };
  state.editMissFlagged = true;
  state.editMissPending = true;
  return { firstFlag: true };
}

// --------------------------------------------------- gate re-run guard (F)
/* Running the same gate repeatedly with no intervening edit ("edit -> gate ->
 * edit -> gate", or re-running an unchanged gate as a ritual) is a measured
 * waste (153 gate runs in two days; `tsc`/`test:quick` ~25x each). Track each
 * gate's run count; reset on a material edit. Arm when the SAME gate runs
 * `gate_rerun_turns` (default 3) times with zero edits since its previous run.
 * Constant text; one nudge per gate per session. */
const GATE_RERUN_TEXT =
  "TOOL GUARD — the same gate is being re-run with no code change in between (`tsc`/`test:quick`/`lint`). Batch a coherent set of edits, THEN run the gate once (`.agents/rules/00-operating.md` §Gate batching). Prefer the cheapest covering tier (`gates --phase=quick`) over the full battery, and read the failing gate's output instead of re-running it blind. A re-run is warranted only after a real edit, a new failure, an integration/rebase, or when the dispatch requires it.";

const DEFAULT_GATE_RERUN_TURNS = 3;

/* Normalize a bash command to the gate it runs, or null when it is not a gate.
 * Only the project-level gates that the recon showed repeating. Pure. */
function gateKey(command) {
  const cmd = String(command || "");
  if (/\btsc\b.*--noEmit|\bnpx\s+tsc\b/.test(cmd)) return "tsc";
  const m = cmd.match(/\bnpm\s+run\s+(test:[a-z-]+|lint[a-z:-]*|build)\b/);
  if (m) return m[1];
  if (/\beslint\b/.test(cmd)) return "eslint";
  return null;
}

/* Record a gate run. Any material edit (via `noteToolCall`) resets all counters,
 * so a gate re-run after an edit never counts. Returns { fire, key, count }. */
function noteGateRun(state, command, threshold) {
  const key = gateKey(command);
  if (!key) return { fire: false, key: null, count: 0 };
  const entry = state.gateRuns.get(key) || { count: 0, atFlag: 0 };
  entry.count += 1;
  state.gateRuns.set(key, entry);
  const t = Number.isFinite(threshold) && threshold > 0 ? threshold : DEFAULT_GATE_RERUN_TURNS;
  const sinceFlag = entry.count - entry.atFlag;
  if (!state.gateRerunFlagged.has(key) && sinceFlag >= t) {
    state.gateRerunFlagged.add(key);
    entry.atFlag = entry.count;
    state.gateRerunPending = true;
    return { fire: true, key, count: entry.count };
  }
  return { fire: false, key, count: entry.count };
}

/* A material edit resets the gate counters: the batched edit invalidates the
 * previous gate result, so the next run is legitimate. */
function resetGateRuns(state) {
  state.gateRuns = new Map();
}

/* ------------------------------------------------- auto clear-resume (F-051)
 *
 * The guard cannot relaunch a session, and the runner cannot see a session's
 * request context. The handshake is a small marker file: when a PRIMARY session
 * crosses the `intervene` request level, the plugin writes
 * `.agents/context-resume.json`; `agent-harness run` / the TUI read it after the
 * phase and decide (in run-loop-core.mjs) whether the exit was a genuine
 * context boundary with recorded progress.
 *
 * A linked feature worktree names its feature on the branch. A MAIN checkout
 * does not, so F-061 allows a main marker only when exactly ONE recent
 * checkpoint is provable (the bounded selector below). Everything else keeps
 * the advisory nudge: no marker means no auto-resume.
 */
const CONTEXT_RESUME_SCHEMA = 1;
const CONTEXT_RESUME_REL = ".agents/context-resume.json";

/* How far back a main-checkout checkpoint may have been written when the
 * plugin did not observe this session's start (a plugin reload). A checkpoint
 * written DURING the session is accepted regardless of age, because its
 * `session:` field is the stronger identity signal. */
const MAIN_RESUME_WINDOW_MS = 2 * 60 * 60 * 1000;
/* Two checkpoints closer than this are "equally recent" -> ambiguous, no
 * marker. A visible ordering is required, never a coin flip. */
const MAIN_RESUME_AMBIGUITY_MS = 60 * 1000;

/* Harness worktree branch -> feature id (`f-051` -> `F-051`), or null. Only the
 * harness's own branch shape counts, so a docs branch (`docs/f-239-...`) never
 * fabricates a feature for the runner. */
function featureFromBranch(branch) {
  const m = String(branch || "").trim().match(/^[fF]-(\d+)\b/);
  return m ? "F-" + m[1] : null;
}

/* Normalize the marker payload. Unknown/missing fields are never invented: an
 * absent token count or checkpoint count stays null/0, and the runner's
 * freshness + progress gates make a thin marker useless rather than dangerous. */
function contextResumeMarker(fields) {
  const f = fields || {};
  const tokens = Number(f.tokens);
  const count = Number(f.checkpointCount);
  const marker = {
    schema: CONTEXT_RESUME_SCHEMA,
    feature: f.feature ? String(f.feature) : null,
    sessionID: f.sessionID ? String(f.sessionID) : null,
    tokens: Number.isFinite(tokens) ? tokens : null,
    at: f.at ? String(f.at) : new Date().toISOString(),
    checkpoint_count: Number.isFinite(count) ? count : 0,
  };
  /* F-082: the exact handoff stem the marker was read from. A batch program may
   * checkpoint to a slug handoff (`F-373-390.md`) whose feature resolver only
   * yields `F-373`; the consumer must seed from the file that actually holds the
   * checkpoint, not from `<feature>.md`. Additive: absent means the old shape. */
  if (f.handoff) marker.handoff = String(f.handoff);
  /* Only a positive main flag is emitted: the linked-worktree marker shape must
   * stay byte-compatible with the runner's F-051 contract. */
  if (f.main === true) marker.main = true;
  return marker;
}

/* Pick the ONE feature a main-checkout context boundary may resume. Inputs are
 * facts the plugin already read (file text is parsed by checkpoint.js):
 *
 *   sessionID         the primary session that crossed the ceiling
 *   sessionStartedAt  when this plugin saw that session start (ms, optional)
 *   candidates        [{ feature, checkpointCount, session, updated, landed }]
 *   now / windowMs / ambiguityMs  injectable for deterministic tests
 *
 * Precedence:
 *   1. candidates whose checkpoint records THIS session id (strongest);
 *   2. otherwise checkpoints written during this session, or — when the start
 *      is unknown — within the bounded recency window.
 * A landed candidate is never selected. Among the pool, the newest wins only
 * when it is strictly newer than the runner-up by `ambiguityMs`; otherwise the
 * result is an explicit ambiguity stop (no marker, never a guess).
 */
function selectMainResumeCandidate(input) {
  const src = input || {};
  const nowRaw = Number(src.now);
  const now = Number.isFinite(nowRaw) ? nowRaw : Date.now();
  const windowRaw = Number(src.windowMs);
  const windowMs = Number.isFinite(windowRaw) && windowRaw > 0 ? windowRaw : MAIN_RESUME_WINDOW_MS;
  const ambiguityRaw = Number(src.ambiguityMs);
  const ambiguityMs =
    Number.isFinite(ambiguityRaw) && ambiguityRaw >= 0 ? ambiguityRaw : MAIN_RESUME_AMBIGUITY_MS;
  const sessionID = src.sessionID ? String(src.sessionID) : "";
  const startedRaw = Number(src.sessionStartedAt);
  const started = Number.isFinite(startedRaw) && startedRaw > 0 ? startedRaw : null;
  const floor = started ? Math.max(started, now - windowMs) : now - windowMs;

  /* One row per feature: two handoff files can name the same board row (a
   * declared slug and an id-shaped file). Keep the newest, never double-count. */
  const byFeature = new Map();
  for (const raw of Array.isArray(src.candidates) ? src.candidates : []) {
    if (!raw || typeof raw !== "object") continue;
    const feature = raw.feature ? String(raw.feature) : "";
    const checkpointCount = Number(raw.checkpointCount) || 0;
    const updated = Number(raw.updated) || 0;
    if (!feature || checkpointCount <= 0 || updated <= 0 || raw.landed === true) continue;
    const candidate = {
      feature,
      checkpointCount,
      session: raw.session ? String(raw.session) : null,
      updated,
      handoff: raw.handoff ? String(raw.handoff) : null,
    };
    const key = feature.toUpperCase();
    const prior = byFeature.get(key);
    if (!prior || candidate.updated > prior.updated) byFeature.set(key, candidate);
  }
  const all = [...byFeature.values()];
  if (!all.length) return { feature: null, reason: "no checkpointed feature in this checkout", candidates: 0 };

  const own = sessionID ? all.filter((c) => c.session === sessionID) : [];
  const pool = own.length ? own : all.filter((c) => c.updated >= floor);
  if (!pool.length) {
    return {
      feature: null,
      reason: `no checkpoint written during this session or within ${Math.round(windowMs / 60000)}m`,
      candidates: all.length,
    };
  }
  const sorted = pool
    .slice()
    .sort((a, b) => b.updated - a.updated || a.feature.localeCompare(b.feature));
  const top = sorted[0];
  if (sorted.length === 1) {
    return {
      feature: top.feature,
      checkpointCount: top.checkpointCount,
      handoff: top.handoff,
      reason: own.length
        ? `checkpoint for ${top.feature} records this session`
        : `only recent checkpoint is ${top.feature}`,
      candidates: 1,
    };
  }
  const second = sorted[1];
  if (top.updated - second.updated >= ambiguityMs) {
    return {
      feature: top.feature,
      checkpointCount: top.checkpointCount,
      handoff: top.handoff,
      reason: `most recent of ${sorted.length} checkpoints is ${top.feature}`,
      candidates: sorted.length,
    };
  }
  return {
    feature: null,
    reason:
      `ambiguous: ${sorted.length} checkpoints are equally recent (` +
      sorted.map((c) => c.feature).join(", ") +
      `)`,
    candidates: sorted.length,
    ambiguous: true,
  };
}

/* Auto clear-resume arms at every band whose nudge tells a compliant
 * orchestrator to STOP or move to a fresh bounded context:
 *   - request levels: checkpoint (120K) and intervene (160K) — F-066;
 *   - turn bands: checkpoint (60), new-context (80) and hard (100) — F-082.
 * The turn-band checkpoint is a separate trigger from the request band; a
 * session that stops at turn 60 with 118K in context (below the request
 * checkpoint threshold) otherwise leaves no marker and waits for manual
 * /resume. Pure so the arm rule is unit-tested independently of the plugin's
 * event loop. */
function shouldWriteContextResume(level) {
  return (
    level === "checkpoint" ||
    level === "intervene" ||
    level === "new-context" ||
    level === "hard"
  );
}

/* ------------------------------------------- agy worktree reroot & Stop gate
 *
 * Antigravity (`agy`) has no `workdir` parameter on `run_command` and resolves
 * relative `edit_file` paths against the workspace the CLI launched in. When a
 * primary session owns a linked feature worktree (`.serve/sessions/<sid>.worktree`),
 * `PreToolUse` uses `overwrite` to rewrite commands and code file targets into
 * that worktree rather than blocking with a main-checkout error.
 */
function shellQuotePath(p) {
  const s = String(p || "");
  if (/^[A-Za-z0-9_./:-]+$/.test(s)) return s;
  return `'${s.replace(/'/g, "'\\''")}'`;
}

function expandHomeDir(p, homeDir) {
  const s = String(p || "").trim();
  if (!s) return "";
  const home = homeDir || os.homedir();
  if (s === "~") return home;
  if (s.startsWith("~/") || s.startsWith("~\\")) return path.join(home, s.slice(2));
  return s;
}

function isSameOrChildPath(candidate, parent) {
  const a = normalizeRootPath(candidate);
  const b = normalizeRootPath(parent);
  if (!a || !b) return false;
  if (process.platform === "win32" || /^[a-z]:\//i.test(a) || /^[a-z]:\//i.test(b)) {
    const la = a.toLowerCase();
    const lb = b.toLowerCase();
    return la === lb || la.startsWith(lb + "/");
  }
  return a === b || a.startsWith(b + "/");
}

function rewriteAgyCommandForWorktree(command, worktreeDir, mainRoot) {
  const cmd = String(command || "");
  const wtRaw = String(worktreeDir || "").trim();
  if (!cmd || !wtRaw) return null;
  const wt = path.resolve(expandHomeDir(wtRaw));
  const main = mainRoot ? path.resolve(expandHomeDir(mainRoot)) : null;

  const cd = rerootBash(cmd);
  if (cd) {
    const target = path.resolve(expandHomeDir(cd.workdir));
    if (isSameOrChildPath(target, wt)) return null;
    if (main && isSameOrChildPath(target, main)) {
      return { command: `cd ${shellQuotePath(wt)} && ${cd.command}`, via: "isolate" };
    }
    return null;
  }

  let alreadyInWorktree = false;
  let gitRewritten = false;
  const gitPat = /(\bgit\s+(?:-C|--work-tree[= ])\s*)("([^"]*)"|'([^']*)'|(\S+))/g;
  const rewrittenGit = cmd.replace(gitPat, (full, pre, quotedOrBare, dq, sq, bare) => {
    const rawDir = dq ?? sq ?? bare ?? "";
    const resolvedDir = main ? path.resolve(main, expandHomeDir(rawDir)) : path.resolve(expandHomeDir(rawDir));
    if (isSameOrChildPath(resolvedDir, wt)) {
      alreadyInWorktree = true;
      return full;
    }
    if (main && (rawDir === "." || isSameOrChildPath(resolvedDir, main))) {
      gitRewritten = true;
      return pre + shellQuotePath(wt);
    }
    return full;
  });

  if (gitRewritten) return { command: rewrittenGit, via: "isolate" };
  if (alreadyInWorktree) return null;

  return {
    command: `cd ${shellQuotePath(wt)} && ${cmd}`,
    via: isCodeMutationCommand(cmd) ? "isolate" : "worktree",
  };
}

function rewriteAgyFilePathForWorktree(rawPath, mainRoot, worktreeDir, homeDir) {
  const raw = String(rawPath || "").trim();
  const main = String(mainRoot || "").trim();
  const wt = String(worktreeDir || "").trim();
  if (!raw || !main || !wt) return null;

  const resolvedMain = path.resolve(expandHomeDir(main, homeDir));
  const resolvedWt = path.resolve(expandHomeDir(wt, homeDir));
  const absTarget = path.resolve(resolvedMain, expandHomeDir(raw, homeDir));
  if (isSameOrChildPath(absTarget, resolvedWt)) return null;

  const rel = path.relative(resolvedMain, absTarget).replace(/\\/g, "/");
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return null;
  if (!isCodePath(rel) || isAllowedWriteTarget(rel)) return null;

  return { path: path.join(resolvedWt, rel), rel, via: "isolate" };
}

const DEFAULT_MAX_STOP_CONTINUATIONS = 1;
const STOP_TERMINAL_REASONS = new Set([
  "ERROR",
  "USER_CANCELED",
  "MAX_INVOCATIONS",
  "MAX_FORCED_INVOCATIONS",
  "MAX_TOKEN_BUDGET_EXCEEDED",
  "TERMINAL_CUSTOM_HOOK",
]);

function isVerificationGateCommand(command) {
  const cmd = String(command || "");
  if (!cmd) return false;
  if (gateKey(cmd) != null) return true;
  return /\brun-gates\.js\b|\bnpm\s+test\b|\bnode\s+(?:--test\b|tests\/run\.js\b)/.test(cmd);
}

function shouldContinueOnStop(input) {
  const s = input && typeof input === "object" ? input : {};
  const maxRaw = Number(s.maxContinuations);
  const cap = Number.isFinite(maxRaw) && maxRaw >= 0 ? maxRaw : DEFAULT_MAX_STOP_CONTINUATIONS;
  const reasonUpper = s.terminationReason ? String(s.terminationReason).toUpperCase() : "";

  if (
    s.disabled === true ||
    s.isChild === true ||
    s.fullyIdle === false ||
    s.continuationActive === true ||
    (reasonUpper && STOP_TERMINAL_REASONS.has(reasonUpper)) ||
    (Number(s.stopContinuations) || 0) >= cap ||
    bandRank(s.band) >= BAND_RANK.checkpoint
  ) {
    return { continue: false, kind: null, reason: null };
  }

  if (s.codeModifiedSinceGate === true) {
    const ckptHint =
      s.hasFeature && !s.hasResumableCheckpoint
        ? ` and record a compact checkpoint (\`node scripts/checkpoint.js write --feature ${s.feature} ...\`)`
        : "";
    return {
      continue: true,
      kind: "verify-gate",
      reason:
        "HARNESS STOP GUARD — code files were modified without a passing verification gate since the last edit. " +
        `Run \`npm run test:quick\` (or \`node scripts/qa/run-gates.js --phase=quick\`) to confirm green${ckptHint} before finishing.`,
    };
  }

  if (s.codeModified === true && s.hasFeature && !s.hasResumableCheckpoint) {
    return {
      continue: true,
      kind: "missing-checkpoint",
      reason:
        `HARNESS STOP GUARD — code changes exist for ${s.feature} with no resumable checkpoint yet. ` +
        `Write one compact checkpoint (\`node scripts/checkpoint.js write --feature ${s.feature} ...\`) before ending.`,
    };
  }

  return { continue: false, kind: null, reason: null };
}

/* ------------------------------------------- agy mechanical context cap (F-170)
 *
 * Interactive `agy` sessions ignore advisory nudges past 160K and blow past the
 * 200K long-context cliff. Two-stage mechanical enforcement:
 *   Stage 1 (PreToolUse wrap-up gate): at >= `agy_wrap_up_tokens` (160K) or
 *     >= `hard_safety_turn_limit` (100), allow only checkpoint, finalization,
 *     handoff read/write, checklist/user tools, read-only git status/diff, and
 *     serve stop/prune; deny all new work (code edits, broad reads, subagents,
 *     arbitrary shell).
 *   Stage 2 (PreInvocation hard terminate): at >= `agy_hard_terminate_tokens`
 *     (190K) or > `agy_wrap_up_grace_turns` (4) turns in wrap-up while NOT
 *     finalizing, save a deterministic fallback checkpoint + arm
 *     `.agents/context-resume.json` and terminate with strict protojson
 *     `errorMessage` + `terminationBehavior: "terminate"`.
 */
const AGY_WRAP_UP_ALWAYS_ALLOW = new Set([
  "update_steps",
  "todowrite",
  "task_boundary",
  "notify_user",
  "ask_question",
]);
const AGY_WRAP_UP_READ_TOOLS = new Set(["read_file", "view_file", "read"]);
const AGY_WRAP_UP_SHELL_TOOLS = new Set(["run_command", "bash", "shell"]);
const AGY_WRAP_UP_BACKLOG_SUBS = new Set(["archive", "worktree-prune", "sync", "list", "show", "status"]);
const AGY_WRAP_UP_SERVE_SUBS = new Set(["stop", "stop-all", "prune", "reap", "list", "status"]);
const AGY_WRAP_UP_GIT_READ_SUBS = new Set(["status", "diff", "rev-parse", "log", "branch"]);
const NODE_DANGEROUS_FLAGS = new Set(["-e", "--eval", "-p", "--print", "-r", "--require", "--import"]);

function agyContextCapEnabled(env) {
  const e = env || process.env;
  if (String(e.AGENT_AGY_CONTEXT_CAP || "") === "0") return false;
  if (String(e.AGENT_AGY_HARD_CAP || "") === "0") return false;
  return true;
}

function isAgyHandoffPath(rawPath, opts) {
  const raw = String(rawPath || "").trim();
  if (!raw) return false;
  const homeDir = opts && opts.homeDir;
  const base = opts && opts.repoRoot ? path.resolve(expandHomeDir(opts.repoRoot, homeDir)) : process.cwd();
  const abs = path.resolve(base, expandHomeDir(raw, homeDir));
  const posix = abs.replace(/\\/g, "/");
  return /(?:^|\/)\.agents\/handoffs\/[^/]+\.md$/i.test(posix);
}

function classifyAgyWrapUpSegment(segment) {
  const raw = String(segment || "").trim();
  if (!raw) return { allow: true, finalizing: false };
  const tokens = tokenize(raw);
  if (!tokens.length) return { allow: true, finalizing: false };
  if (contentCodeMutation(tokens, raw)) return { allow: false, finalizing: false };

  const clean = tokens.filter((t) => !isRedirection(t));
  const headInfo = commandHead(clean);
  if (!headInfo) return { allow: false, finalizing: false };
  const { head, args } = headInfo;

  if (head === "cd") {
    return { allow: args.length === 1 && !args[0].startsWith("-"), finalizing: false };
  }

  if (head === "npm") {
    if (args[0] === "run" && args[1]) {
      const script = args[1];
      if (script === "finalize" || script === "ship") return { allow: true, finalizing: true };
      if (script === "checkpoint") return { allow: true, finalizing: false };
      if (script === "backlog") {
        const sub = args.slice(2).find((a) => a !== "--" && !a.startsWith("-"));
        return { allow: !sub || AGY_WRAP_UP_BACKLOG_SUBS.has(sub), finalizing: sub === "archive" };
      }
      if (script === "serve") {
        const sub = args.slice(2).find((a) => a !== "--" && !a.startsWith("-"));
        return { allow: Boolean(sub && AGY_WRAP_UP_SERVE_SUBS.has(sub)), finalizing: false };
      }
    }
    return { allow: false, finalizing: false };
  }

  if (head === "node") {
    let scriptIdx = -1;
    for (let i = 0; i < args.length; i++) {
      const a = args[i];
      if (NODE_DANGEROUS_FLAGS.has(a) || /^--(?:eval|print|require|import)=/.test(a)) {
        return { allow: false, finalizing: false };
      }
      if (!a.startsWith("-")) {
        scriptIdx = i;
        break;
      }
    }
    if (scriptIdx === -1) return { allow: false, finalizing: false };
    const script = args[scriptIdx].replace(/\\/g, "/");
    const rest = args.slice(scriptIdx + 1);
    if (/(?:^|\/)scripts\/(?:finalize|ship)\.js$/.test(script)) {
      return { allow: true, finalizing: true };
    }
    if (/(?:^|\/)scripts\/checkpoint\.js$/.test(script)) {
      return { allow: true, finalizing: false };
    }
    if (/(?:^|\/)scripts\/backlog\.js$/.test(script)) {
      const sub = rest.find((a) => !a.startsWith("-"));
      return {
        allow: Boolean(sub && AGY_WRAP_UP_BACKLOG_SUBS.has(sub)),
        finalizing: sub === "archive" || sub === "worktree-prune",
      };
    }
    if (/(?:^|\/)scripts\/serve\.js$/.test(script)) {
      const sub = rest.find((a) => !a.startsWith("-"));
      return { allow: Boolean(sub && AGY_WRAP_UP_SERVE_SUBS.has(sub)), finalizing: false };
    }
    return { allow: false, finalizing: false };
  }

  const git = gitSubcommand(clean);
  if (git && AGY_WRAP_UP_GIT_READ_SUBS.has(git.subcommand)) {
    if (git.subcommand === "branch") {
      const mutating = git.args.some(
        (a) => /^-[dDmMcCf]$|^--(?:delete|move|copy|force|set-upstream|unset-upstream|edit-description)/.test(a)
      );
      const positionals = git.args.filter((a) => !a.startsWith("-"));
      if (mutating || positionals.length > 0) return { allow: false, finalizing: false };
    }
    return { allow: true, finalizing: false };
  }

  return { allow: false, finalizing: false };
}

function isAgyFinalizationCommand(command) {
  const segments = splitSegments(String(command || "")).filter((s) => s.trim().length > 0);
  if (!segments.length) return false;
  let sawFinalize = false;
  for (const seg of segments) {
    const res = classifyAgyWrapUpSegment(seg);
    if (!res.allow) return false;
    if (res.finalizing) sawFinalize = true;
  }
  return sawFinalize;
}

function isAgyWrapUpToolCall(toolName, args, opts) {
  const tool = String(toolName || "").toLowerCase();
  const a = args && typeof args === "object" ? args : {};
  const o = opts && typeof opts === "object" ? opts : {};

  if (AGY_WRAP_UP_ALWAYS_ALLOW.has(tool)) {
    return { allow: true, finalizing: false, reason: null };
  }

  if (EDIT_TOOLS.has(tool) || AGY_WRAP_UP_READ_TOOLS.has(tool)) {
    const rawTarget = a.Path || a.TargetFile || a.filePath || a.file_path || a.path || "";
    if (isAgyHandoffPath(rawTarget, o)) {
      return { allow: true, finalizing: false, reason: null };
    }
  } else if (AGY_WRAP_UP_SHELL_TOOLS.has(tool)) {
    const cmd = String(a.CommandLine || a.command || "");
    const segments = splitSegments(cmd).filter((s) => s.trim().length > 0);
    if (segments.length > 0) {
      let allAllow = true;
      let finalizing = false;
      for (const seg of segments) {
        const res = classifyAgyWrapUpSegment(seg);
        if (!res.allow) {
          allAllow = false;
          break;
        }
        if (res.finalizing) finalizing = true;
      }
      if (allAllow) return { allow: true, finalizing, reason: null };
    }
  }

  const k = (n) => (Number.isFinite(n) ? `${Math.round(n / 1000)}K` : null);
  const tokStr = k(o.tokens);
  const capStr = k(o.wrapUpTokens) || `${Math.round(DEFAULT_AGY_CAP.agy_wrap_up_tokens / 1000)}K`;
  const metric = tokStr ? `${tokStr} tokens >= ${capStr} cap` : `>= ${capStr} cap`;
  const feature = o.feature ? String(o.feature) : "<id>";
  return {
    allow: false,
    finalizing: false,
    reason:
      `CONTEXT CAP — wrap-up gate active (${metric}): blocked \`${tool || "tool"}\`. ` +
      `Do not start new work past the cap. Allowed wrap-up actions only: write a checkpoint (\`node scripts/checkpoint.js write --feature ${feature} ...\`), ` +
      `read/edit \`.agents/handoffs/${feature}.md\`, update \`update_steps\`, check read-only \`git status\`/\`git diff\`, stop serves, or run ` +
      `\`npm run finalize -- --feature ${feature}\` if ready to land. Then STOP and ask the user to run \`/compact\` or start a fresh \`agy\` session. ` +
      "(Set `AGENT_AGY_CONTEXT_CAP=0` to disable.)",
  };
}

function agyCapTerminateMessage(info) {
  const s = info && typeof info === "object" ? info : {};
  const k = (n) => (Number.isFinite(n) ? `${Math.round(n / 1000)}K` : "?");
  const feature = s.feature ? String(s.feature) : null;
  const detail =
    s.reason === "hard-token-ceiling"
      ? `${k(s.tokens)} tokens reached ${k(s.hardTokens)} hard ceiling`
      : s.reason === "wrap-up-grace-exceeded"
        ? `exceeded ${s.graceTurns || DEFAULT_AGY_CAP.agy_wrap_up_grace_turns} wrap-up turns past ${k(s.wrapUpTokens)} cap (${k(s.tokens)} tokens)`
        : `turn ${s.turns || "?"} reached hard safety ceiling (${k(s.tokens)} tokens)`;
  const ckpt = feature
    ? s.checkpointWritten
      ? ` A fallback checkpoint was saved for ${feature} (\`.agents/handoffs/${feature}.md\`).`
      : ` Resume state is tracked in \`.agents/handoffs/${feature}.md\`.`
    : "";
  const resumeCmd = feature
    ? `\`node scripts/checkpoint.js resume --feature ${feature}\``
    : "`node scripts/checkpoint.js resume --feature <id>`";
  return (
    `CONTEXT CAP — token budget exceeded (${detail}). Session stopped before the 200K long-context cliff.${ckpt} ` +
    `Next step: run \`/compact\` with focus instructions to continue here, or open a fresh \`agy\` session and run ${resumeCmd}. ` +
    "(Set `AGENT_AGY_CONTEXT_CAP=0` to disable.)"
  );
}

/* ------------------------------------ OpenCode mechanical context gate (F-183)
 *
 * Parity with the agy wrap-up gate for OpenCode sessions. At the `new-context`
 * band (request intervene >= 160K or 80 turns) and the `hard` band (100 turns,
 * or the hard token ceiling) non-wrap-up tools are denied mechanically instead
 * of only being nudged. Checkpoint/finalize/handoff/read-only recovery remain
 * allowed so a session can always save state or land an already-verified
 * change. The finalization carve-out is scoped to the single finalize/ship
 * command: it never turns off the gate for subsequent turns or tools.
 */
function isFinalizeCommand(command) {
  return isAgyFinalizationCommand(command);
}

function noteFinalizeStart(state, command) {
  if (!state || typeof state !== "object") return false;
  const cmd = String(command || "");
  if (!isFinalizeCommand(cmd)) return false;
  state.finalizeInFlight = true;
  state.finalizeCommandHash = shortHash(cmd);
  state.finalizeStartedAt = Date.now();
  return true;
}

function noteFinalizeEnd(state) {
  if (!state || typeof state !== "object") return false;
  const was = Boolean(state.finalizeInFlight);
  state.finalizeInFlight = false;
  state.finalizeCommandHash = null;
  state.finalizeStartedAt = null;
  return was;
}

function openCodeContextGateEnabled(env) {
  const e = env || process.env;
  if (String(e.AGENT_CONTEXT_CAP || "") === "0") return false;
  if (String(e.AGENT_OPENCODE_CONTEXT_CAP || "") === "0") return false;
  return true;
}

function evaluateOpenCodeContextGate(state, thresholds, opts) {
  const o = opts && typeof opts === "object" ? opts : {};
  const cfg = (thresholds && thresholds.agyCap) || DEFAULT_AGY_CAP;
  const hardTokens = Number.isFinite(cfg.agy_hard_terminate_tokens)
    ? cfg.agy_hard_terminate_tokens
    : DEFAULT_AGY_CAP.agy_hard_terminate_tokens;
  const tokens = Number.isFinite(o.tokens)
    ? o.tokens
    : state && Number.isFinite(state.requestTokens)
      ? state.requestTokens
      : null;
  const band = pressureBand(state || {}, thresholds || parseThresholds(""));
  if (!openCodeContextGateEnabled(o.env)) {
    return { active: false, action: "allow", band, tokens, reason: "disabled" };
  }
  if (band === "hard" || (tokens != null && tokens >= hardTokens)) {
    return { active: true, action: "hard", band, tokens, reason: "hard-safety-ceiling" };
  }
  if (band === "new-context") {
    return { active: true, action: "wrap-up", band, tokens, reason: "new-context-intervene" };
  }
  return { active: false, action: "allow", band, tokens, reason: null };
}

function isOpenCodeWrapUpToolCall(toolName, args, opts) {
  const tool = String(toolName || "").toLowerCase();
  const a = args && typeof args === "object" ? args : {};
  const o = opts && typeof opts === "object" ? opts : {};
  const ALWAYS_ALLOW = new Set([
    "todowrite", "todo", "question", "notify_user", "update_steps", "task_boundary",
    "backlog_list", "session_info", "orient", "where", "read", "grep", "glob",
  ]);
  if (ALWAYS_ALLOW.has(tool)) return { allow: true, finalizing: false, reason: null };
  if (EDIT_TOOLS.has(tool) || tool === "write" || tool === "patch" || tool === "apply_patch") {
    const rawTarget = a.Path || a.TargetFile || a.filePath || a.file_path || a.path || "";
    if (isAgyHandoffPath(rawTarget, o)) return { allow: true, finalizing: false, reason: null };
  } else if (AGY_WRAP_UP_SHELL_TOOLS.has(tool)) {
    const cmd = String(a.CommandLine || a.command || a.cmd || "");
    const segments = splitSegments(cmd).filter((s) => s.trim().length > 0);
    if (segments.length > 0) {
      let allAllow = true;
      let finalizing = false;
      for (const seg of segments) {
        const res = classifyAgyWrapUpSegment(seg);
        if (!res.allow) {
          allAllow = false;
          break;
        }
        if (res.finalizing) finalizing = true;
      }
      if (allAllow) return { allow: true, finalizing, reason: null };
    }
  }
  const toolReason =
    `CONTEXT GUARD — mechanical ${o.action === "hard" ? "hard safety ceiling" : "intervene/wrap-up gate"}: ` +
    `blocked \`${tool || "tool"}\`. Stop starting new work. Allowed wrap-up actions only: checkpoint ` +
    `(\`node scripts/checkpoint.js write --feature ${o.feature || "<id>"} ...\`), handoff read/write, ` +
    `read-only checks (\`git status\`/\`git diff\`, read/grep/glob), or one \`npm run finalize -- --feature ` +
    `${o.feature || "<id>"}\` if ready to land. Then STOP — the next context resumes from the checkpoint ` +
    `or auto-resume marker.`;
  return { allow: false, finalizing: false, reason: toolReason };
}

/* Durable context-resume location. A linked worktree is disposable and is
 * pruned once its branch lands, taking `.agents/context-resume.json` with it.
 * The main checkout's `.serve/context-resume/` survives prune/recreate, so the
 * guard mirrors markers there and consumers fall back to it. Pure filesystem
 * parsing (no git subprocess) keeps this usable from sync hooks. */
function mainCheckoutRoot(root) {
  const base = path.resolve(String(root || "."));
  try {
    const st = fsSync.statSync(path.join(base, ".git"));
    if (st.isDirectory()) return base;
    const text = fsSync.readFileSync(path.join(base, ".git"), "utf8");
    const m = text.match(/^gitdir:\s*(.+)$/m);
    if (!m) return base;
    const gitdir = path.resolve(base, m[1].trim());
    if (process.platform === "win32") {
      const norm = gitdir.replace(/\\/g, "/");
      if (/\/\.git\/worktrees\/[^/]+$/.test(norm)) return path.resolve(gitdir, "..", "..", "..");
    }
    if (path.basename(path.dirname(gitdir)) === "worktrees" && path.basename(gitdir) && path.basename(path.dirname(path.dirname(gitdir))) === ".git") {
      return path.resolve(gitdir, "..", "..", "..");
    }
    return base;
  } catch {
    return base;
  }
}

function durableContextResumeDir(root) {
  return path.join(mainCheckoutRoot(root), ".serve", "context-resume");
}

function durableContextResumePath(root, feature) {
  const key = String(feature || "unknown").replace(/[^A-Za-z0-9._-]/g, "_");
  return path.join(durableContextResumeDir(root), `${key}.json`);
}

function evaluateAgyContextCap(state, thresholds, opts) {
  const o = opts && typeof opts === "object" ? opts : {};
  const cfg = (thresholds && thresholds.agyCap) || DEFAULT_AGY_CAP;
  const wrapUpTokens = Number.isFinite(cfg.agy_wrap_up_tokens)
    ? cfg.agy_wrap_up_tokens
    : DEFAULT_AGY_CAP.agy_wrap_up_tokens;
  const hardTokens = Number.isFinite(cfg.agy_hard_terminate_tokens)
    ? cfg.agy_hard_terminate_tokens
    : DEFAULT_AGY_CAP.agy_hard_terminate_tokens;
  const graceTurns = Number.isFinite(cfg.agy_wrap_up_grace_turns)
    ? cfg.agy_wrap_up_grace_turns
    : DEFAULT_AGY_CAP.agy_wrap_up_grace_turns;
  const hardTurns = Number.isFinite(thresholds?.turns?.hard_safety_turn_limit)
    ? thresholds.turns.hard_safety_turn_limit
    : DEFAULT_TURNS.hard_safety_turn_limit;

  const tokens = state && Number.isFinite(state.requestTokens) ? state.requestTokens : null;
  const turns = state && Number.isFinite(state.turns) ? state.turns : 0;

  if (!agyContextCapEnabled(o.env)) {
    if (state && typeof state === "object") {
      state.capWrapUpActive = false;
      state.capWrapUpTurns = 0;
      state.capFinalizing = false;
    }
    return {
      active: false,
      action: "allow",
      entered: false,
      finalizing: false,
      reason: "disabled",
      tokens,
      turns,
      wrapUpTurns: 0,
      wrapUpTokens,
      hardTokens,
      graceTurns,
    };
  }

  const overWrapUpTokens = tokens != null && tokens >= wrapUpTokens;
  const overHardTurns = turns >= hardTurns;
  if (!overWrapUpTokens && !overHardTurns) {
    if (state && typeof state === "object") {
      state.capWrapUpActive = false;
      state.capWrapUpTurns = 0;
      state.capFinalizing = false;
    }
    return {
      active: false,
      action: "allow",
      entered: false,
      finalizing: false,
      reason: null,
      tokens,
      turns,
      wrapUpTurns: 0,
      wrapUpTokens,
      hardTokens,
      graceTurns,
    };
  }

  const entered = Boolean(state && !state.capWrapUpActive);
  let wrapUpTurns = state ? Number(state.capWrapUpTurns) || 0 : 0;
  if (state && typeof state === "object") {
    state.capWrapUpActive = true;
    if (o.newTurn !== false) {
      wrapUpTurns += 1;
      state.capWrapUpTurns = wrapUpTurns;
    }
  }

  if (state && state.capFinalizing === true) {
    return {
      active: true,
      action: "wrap-up",
      entered,
      finalizing: true,
      reason: "finalization-carve-out",
      tokens,
      turns,
      wrapUpTurns,
      wrapUpTokens,
      hardTokens,
      graceTurns,
    };
  }

  if (tokens != null && tokens >= hardTokens) {
    return {
      active: true,
      action: "terminate",
      entered,
      finalizing: false,
      reason: "hard-token-ceiling",
      tokens,
      turns,
      wrapUpTurns,
      wrapUpTokens,
      hardTokens,
      graceTurns,
    };
  }

  if (wrapUpTurns > graceTurns) {
    return {
      active: true,
      action: "terminate",
      entered,
      finalizing: false,
      reason: overWrapUpTokens ? "wrap-up-grace-exceeded" : "hard-turn-ceiling",
      tokens,
      turns,
      wrapUpTurns,
      wrapUpTokens,
      hardTokens,
      graceTurns,
    };
  }

  return {
    active: true,
    action: "wrap-up",
    entered,
    finalizing: false,
    reason: overWrapUpTokens ? "wrap-up-tokens" : "hard-turns",
    tokens,
    turns,
    wrapUpTurns,
    wrapUpTokens,
    hardTokens,
    graceTurns,
  };
}

module.exports = {
  CONTEXT_RESUME_SCHEMA,
  CONTEXT_RESUME_REL,
  MAIN_RESUME_WINDOW_MS,
  MAIN_RESUME_AMBIGUITY_MS,
  SESSION_STATE_SCHEMA,
  featureFromBranch,
  contextResumeMarker,
  shouldWriteContextResume,
  selectMainResumeCandidate,
  DEFAULT_TURNS,
  DEFAULT_STUCK,
  DEFAULT_REQUEST,
  DEFAULT_AGY_CAP,
  DEFAULT_TODO,
  TODO_TEXTS,
  AGY_TODO_TEXTS,
  AGY_TODO_USE_TEXT,
  AGY_TODO_STALE_TEXT,
  AGY_TODO_INVALID_TEXT,
  AGY_TODO_NOCURRENT_TEXT,
  AGY_TODO_CLOSE_TEXT,
  TODO_USE_TEXT,
  TODO_STALE_TEXT,
  TODO_INVALID_TEXT,
  TODO_NOCURRENT_TEXT,
  TODO_CLOSE_TEXT,
  BAND_TEXT,
  AGY_BAND_TEXT,
  FINALIZE_IN_FLIGHT_TEXT,
  GUARD_PROVENANCE,
  NO_STATE_TEXT,
  FAILURE_TEXT,
  LOOP_TEXT,
  FUNDS_TEXT,
  BAND_RANK,
  REQUEST_BAND,
  fundsText,
  fundsError,
  fundsArmText,
  modelLabel,
  parseThresholds,
  turnBand,
  bandRank,
  requestBand,
  pressureBand,
  bandText,
  normalizeRuntime,
  guardEntries,
  guardTexts,
  composeGuardText,
  composeAgyDeltaGuardText,
  PERSONA_HINTS,
  personaHintFor,
  personaHintText,
  armPersonaHint,
  requestLevel,
  requestTokensOf,
  stableStringify,
  shortHash,
  isLoopExempt,
  isMaterial,
  loopKey,
  createSessionState,
  serializeSessionState,
  deserializeSessionState,
  noteAssistant,
  noteToolCall,
  noteToolResult,
  normalizeTodos,
  noteTodoWrite,
  armTodoNudge,
  formatGuardEvent,
  branchSwitch,
  branchSwitchText,
  isCodePath,
  isCodeMutationCommand,
  classifyCommand,
  gitPathspecs,
  isAllowedWriteTarget,
  stripQuoted,
  mainEditText,
  shellSelfKill,
  SELFKILL_TEXT,
  DOGFOOD_MARKER,
  mainEditGuardEnabled,
  INSPECT_TEXT,
  AGY_INSPECT_TEXT,
  READ_TEXTS,
  AGY_READ_TEXTS,
  DUMP_TEXT,
  WAIT_TEXT,
  AGY_WAIT_TEXT,
  EDIT_MISS_TEXT,
  AGY_EDIT_MISS_TEXT,
  GATE_RERUN_TEXT,
  inspectBlockText,
  repeatInspectBlock,
  pollBlockText,
  toolBlockEnabled,
  pollCommand,
  notePollCall,
  noteInspect,
  noteEditAfter,
  gateKey,
  noteGateRun,
  resetGateRuns,
  DEFAULT_INSPECT_REARM_EVERY,
  DEFAULT_GATE_RERUN_TURNS,
  READ_LARGE_BYTES,
  STATE_DOC_READ_BYTES,
  stateDocPath: outlineLib.isStateDocPath,
  stateDocReadDecision: outlineLib.stateDocReadDecision,
  stateDocReadText: outlineLib.stateDocReadText,
  SHELL_INSPECT_TOOLS,
  commandHead,
  inspectCommand,
  rerootBash,
  dumpCommand,
  noteReadBefore,
  noteReadAfter,
  clearOneShot,
  normalizeRootPath,
  ownsLocation,
  shellQuotePath,
  rewriteAgyCommandForWorktree,
  rewriteAgyFilePathForWorktree,
  DEFAULT_MAX_STOP_CONTINUATIONS,
  STOP_TERMINAL_REASONS,
  isVerificationGateCommand,
  shouldContinueOnStop,
  agyContextCapEnabled,
  isAgyFinalizationCommand,
  isAgyWrapUpToolCall,
  agyCapTerminateMessage,
  evaluateAgyContextCap,
  isFinalizeCommand,
  noteFinalizeStart,
  noteFinalizeEnd,
  openCodeContextGateEnabled,
  evaluateOpenCodeContextGate,
  isOpenCodeWrapUpToolCall,
  mainCheckoutRoot,
  durableContextResumeDir,
  durableContextResumePath,
};
