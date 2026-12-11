# F-138 — Console agentic-loop control center — Technical scope

status: scoped
owner: system-architect
predecessor: `.agents/handoffs/F-138.md`
review: `.agents/reviews/agentic-loop-ux/REPORT.md` (findings W1–W12)

This change makes the superadmin console a truthful control center for the
autonomous software factory: board rows become the factory's **Intake**, the
operator can **take / approve / requeue / preview** work through allowlisted
actions, and the Agent Loop tab reports **enablement, runner liveness, next-pick
reason, and budget** honestly instead of inventing them. Board state and factory
state stay one traceable lifecycle — the board is read through the console's own
reader, never re-implemented, and allocation is delegated to the existing CLI so
the two surfaces cannot drift.

It changes **no Prisma schema, no database, and no migration**, and adds **no
new persisted store**: every read is from artifacts the loop already writes, and
every write is an existing field or an existing CLI command.

## 1. Surfaces + data flow

```
Board (open/queued/inprogress)
        │  board(project) — existing console reader (services/board/src/lib/board.ts)
        ▼
GET /api/console/agent-loop ──▶ readAgentLoop(root, { rows })  ──▶ AgentLoopResponse
        │                                   │ factory.intake.rows (eligible, non-journaled)
        │                                   │ enabled · runner · nextReason · budget · controls
        ▼
Agent Loop tab (ConsoleShell.tsx: Board · Testing · Agent loop)

POST /api/console/agent-loop/actions ──▶ spawnSync scripts/orchestrator.js (take/approve/requeue/plan)
                                          or atomic write (pause/resume, feedback-kill/unkill)
```

**Files (live deployed copy under `services/board/src/`):**

- `lib/board.ts#board(project)` — the existing `BacklogBoard` reader (open /
  queued / inprogress / frozen / archive). The only board data source; never a
  shell-out.
- `app/api/console/agent-loop/route.ts` — token-gated `GET`; loads the board,
  projects `open`/`queued`/`inprogress` rows to `FactoryBoardRow[]`, passes them
  to `readAgentLoop(root, { rows })`.
- `lib/agent-loop.ts#readAgentLoop(root, { rows })` — server-only reader that owns
  `AgentLoopResponse`; adds `enabled`, `runner`, `nextReason`, `budget`, and
  passes `rows` into `buildFactoryView`.
- `lib/agent-loop-factory.ts#buildFactoryView` — pure view-model; projects
  eligible, non-journaled board rows into the `intake` station.
- `lib/console-orchestrator.ts` — pure, unit-testable argv/validation contract
  for the CLI delegation.
- `app/api/console/agent-loop/actions/route.ts` — token-gated `POST` for the
  allowlisted interventions.

## 2. Contracts

### `AgentLoopResponse` additions (`lib/agent-loop.ts`)

- `enabled: boolean` — true when autonomy is on for this checkout (`.agents/orchestrator.json`
  `enabled === true`, or `AGENT_HARNESS_ORCHESTRATOR=1`).
- `runner: AgentRunner` — `{ status: "advancing" | "idle" | "stopped" | "unknown", detail: string | null }`.
  `stopped` when autonomy is off; `advancing` only when a `run-loop`/`auto-resume`/`orchestrator`
  serve record is live.
- `nextReason: string | null` — plain-language reason for the next pick
  (priority / blocker / readiness), from `buildNextReason(queue)`.
- `budget: AgentBudget` — `{ configured, perRunUsd, monthlyUsd, note }`, sourced
  from `.agents/orchestrator.json` `budget`; `configured: false` + explicit note
  when no spend guard exists. Never an invented cost.

### Factory intake (`lib/agent-loop-factory.ts`)

- `FactoryViewInput.rows?: FactoryBoardRow[]` — `undefined` means the board could
  not be read; `[]` means it was read and empty.
- `FactoryIntake` — `{ available, note, rows }`; `available` is `Array.isArray(input.rows)`.
- `FactoryBoardRow` — `{ id, task, priority, kind, epic }`.
- `FactoryItem` gains optional `boardKind`, `boardPriority`, `task` (populated only
  for intake cards).
- Eligibility (`intakeEligible`): `open` / `queued` / `inprogress` only (frozen /
  archive excluded). Rows whose id already carries an orchestrator job are
  deduplicated so a feature never appears twice.

### Action contract (`lib/console-orchestrator.ts` + actions route)

- `ORCHESTRATOR_ACTIONS = orchestrator-take | orchestrator-approve | orchestrator-requeue | orchestrator-preview`.
- Feature id validated by `normalizeFeatureId` → trim + uppercase + `/^F-\d+$/`; `null` otherwise.
- argv tails: `take --feature F-<n> --json`, `approve --feature F-<n> --kind plan --json`,
  `requeue --feature F-<n> --json`, `preview` → `plan --json` (no feature id).
- The actions route accepts `{ action, feature }`; `preview` requires no feature.
- `parseOrchestratorOutput` parses the CLI's `--json` payload without trusting its shape.

## 3. Security / trust boundaries

- **Token-gated route.** Both endpoints call `requireConsoleProject(request)`
  (ADR 0002 §2): the harness token resolves to a single project; 401 without one.
  The token travels by bearer/`x-console-token` header, `?token=` query, or the
  `board_token` cookie set by the HTML console page — no token in URL history.
- **Project-scoped target.** The action/read target is always
  `projectRoot(auth.project)` — the token's registered project root, never a
  client-supplied path. 400 when no root is configured; 403 when the checkout has
  no `.agents/` directory.
- **Validated input, no free text, no shell.** The action is a fixed allowlist;
  the only operator input is a feature id matched against `^F-\d+$`. Allocation
  is `spawnSync(process.execPath, [cli, ...fixedArgv])` — **no shell**, no
  interpolated command, no client-supplied argument beyond the validated id.
- **Bounded spawn.** `timeout: ORCHESTRATOR_TIMEOUT_MS = 60_000` and
  `maxBuffer: 1 MiB`; a wedged CLI can never hold the request open or exhaust the
  process.
- **Error surface.** 400 unknown action / invalid JSON / missing feature id /
  no project root; 403 missing `.agents/`; 409 CLI absent; 422 non-zero CLI exit
  (the last stderr line, truncated to 500 chars — actionable without leaking
  stack traces); 500 spawn error / unexpected internal error. Board read failure
  is caught and degrades **Intake only** (`rows: undefined`), never the rest of
  the snapshot; a `NotFoundError` is silent, anything else logs to stderr.
- **No secrets.** Nothing here writes or reads credentials; token resolution is
  via the existing `tokenMap()`.

## 4. Compatibility / rollout

- **Additive API.** `AgentLoopResponse` gains fields and the actions allowlist
  gains entries; existing consumers are unaffected. No field is removed or
  re-typed.
- **No schema / DB / migration.** Reads are from files, writes are existing
  fields or the existing CLI. Nothing touches Prisma.
- **Deployed-safe.** On a non-development checkout (`NODE_ENV !== "development"`,
  `VERCEL`, or no `.agents/`), `readAgentLoop` returns the explicit
  `deployedResponse`: `enabled: false`, runner `unknown`, budget unconfigured,
  intake unavailable, controls unavailable — HTTP 200, never a crash.
- **Reader never throws.** Missing/malformed artifacts degrade the affected lane
  or station to `unknown`/`unavailable`; autonomy defaults OFF (orchestrator
  defaults disabled, enabled only by `.agents/orchestrator.json` or the env var).
- **Controls gated on autonomy.** `buildControls(local, enabled)` marks
  `orchestrator-pause`/`orchestrator-resume` unavailable when `enabled` is false,
  with the reason "Autonomy is off (enable it in .agents/orchestrator.json)." —
  a control can no longer write a pause into a switched-off queue.

## 5. Explicit non-goals

- **No Prisma schema or DB migration changes** (contract fact; do not invent one).
- **No new persisted store** — pause/resume and feedback writes mutate existing
  artifacts; allocation reuses `scripts/orchestrator.js`.
- **No cost attribution engine** — `budget` reports the *configured* caps, not
  realized spend; cost stays `unavailable` where unattributed.
- **No loop-policy change** — queue order, admission, freshness, and kill-switch
  semantics are read as the loop wrote them.
- **No shell, no free text, no arbitrary command execution.**
- **No UI implementation, tests, intent.md, or plan.md in this scope** — the
  frontend (Take button, badges, budget card, cross-link, panel split) and the
  QA/feature doc chain are owned by their respective personas.

## 6. Risks

1. **Scoped spawn exception.** `take`/`approve`/`requeue`/`preview` are a
   deliberate, documented deviation from the "no spawn" rule (ADR 0002 §2). It is
   bounded and argv-fixed, but the trust boundary depends on `orchestrator.js`
   continuing to accept these exact argv forms.
2. **60 s ceiling on `take`.** Worktree creation + scaffold may exceed the timeout
   on a cold checkout; a timeout surfaces as a 500 "Action failed" rather than a
   partial success.
3. **Feature-id normalization is case-lenient.** `f-12` normalizes to `F-12`; this
   is intentional (the CLI contract is uppercase) but means a wrong-case id is
   accepted rather than rejected.
4. **`inprogress` priority placeholder.** Board `inprogress` rows have no priority
   field, so `factoryRows` emits `priority: "?"`; the intake card must not claim a
   priority it does not have.
5. **Board/CLI drift at read time.** Intake is a snapshot; a row taken via the CLI
   between snapshots may briefly appear in both intake and the journaled lane
   until the next read.
6. **Artifact drift.** A shape rename in `.agents/orchestrator.json` or the journal
   degrades to `unknown`/`unavailable`, not a crash — correct, but the operator
   sees a degraded control surface without a direct explanation of which field moved.
