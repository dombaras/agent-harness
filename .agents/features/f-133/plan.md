# F-133 — Factory view: track and visualize the autonomous dev pipeline end-to-end

`execution_mode: dispatched`

## Outcome framing

The solo operator running the agent-harness factory needs to see, at a glance, where every feature sits in the intake→deploy flow, what is moving vs. waiting and why, and whether the factory is healthy — without piecing together raw `orchestrator status` JSON. This plan ships a **read-only terminal station board** (`orchestrator view`) that turns the existing job journal, event log, lander lease, and board into one ordered, self-explanatory view, with an attention scan and a rolling 7-day health summary. It never writes orchestrator state or the event journal.

## Value-first sequence

Each slice ships user-visible value first, then the work that produces it. QA tier per slice.

1. **Slice 1 — Read-only station board (the core outcome).**
   - *Value:* the operator sees every eligible intake row and every non-terminal journaled feature at its ordered station (`intake → design → implement → verify → land → deploy`), each marked queued vs. running with a specific human-readable blocking reason and elapsed phase time — no raw JSON, no conflicting stages.
   - *Work:* add a pure view-model builder + terminal renderer in a new module `templates/scripts/qa/factory-view.js`; wire a thin `view` case into `templates/scripts/orchestrator.js` (`orchestrator view [--json] [--watch]`). The builder consumes `store.readState`, `store.readEvents`, `store.readLandLock`, and `boardRows` (all read-only) and reuses `lib.blockingReason` / `lib.queueOrder` for the per-item reason. `--json` emits the computed view model verbatim (no ANSI) so tests assert it directly.
   - *QA tier:* T1 (pure view-model unit tests with fixtures) + T2 (CLI end-to-end in a temp repo).

2. **Slice 2 — Attention-first scan.**
   - *Value:* approval-required, scheduler-paused, failed/quarantined, and held/stale lander-lease items are called out in a dedicated `attention` list — the operator spots the affected feature and reason without a separate `why` query.
   - *Work:* extend the builder to classify each attention class (`lib.approvalRequired` for high-risk plan approval, `state.paused`, job `failed`/`quarantined`, and `store.landLockStatus` for a held/stale lease) into a machine-readable `attention` array with `{ kind, feature, reason }`.
   - *QA tier:* T1 (fixtures for each attention kind), re-run Slice 1 e2e.

3. **Slice 3 — Rolling 7-day health + attributable cost.**
   - *Value:* the operator judges flow from throughput, median enqueue→`done` cycle time, retries, and failures over a stated 7-day window, with the window, sample size, and coverage visible; cost is shown only when attributable, otherwise labeled unavailable — missing data is never rendered as zero.
   - *Work:* a pure `buildHealth(events, jobs, now)` that scans the event journal for `enqueue`/`transition`→`done` within the window (from `store.readEvents`), computes median cycle time and counts, and attaches `cost: { status: "available" | "unavailable", amount, currency, coverage }`. Cost joins existing provider-usage telemetry (`scripts/qa/provider-stats.js` / `agent-report --cost`) only when a session→feature attribution exists; otherwise `status: "unavailable"` with coverage counts.
   - *QA tier:* T1 (metric fixtures: empty window, median skew, missing cost→unavailable), T2 (CLI e2e over a seeded journal).

4. **Slice 4 — Freshness, `--watch` ≤5s, and the 5 UI states.**
   - *Value:* the view shows when it was last refreshed; live mode reflects a newly journaled transition within one refresh cycle (≤5s). Empty/loading/partial/error states are truthful — an empty factory says "no active work, use the intake workflow" (never "healthy"), a partial view marks missing history/cost unavailable with coverage, and an error names the unreadable source, offers one retry path, and labels the last good snapshot explicitly stale.
   - *Work:* `refreshedAt` timestamp on every view; a `--watch` loop that re-computes and re-renders at a ≤5s interval (`--watch --json` emits one JSON model per cycle). Renderer handles the five states: ideal (lanes populated), empty (CTA → intake), loading (refresh indicator + retained last snapshot), partial (per-measure availability), error (source + retry + stale snapshot).
   - *QA tier:* T2 (CLI e2e: empty repo, one in-flight feature, unreadable board, watch emits a second refresh within the bound).

5. **Slice 5 — Test wiring, lint, deploy, docs/changelog tail.**
   - *Value:* the feature is provably covered and shippable — no orphan tests, no un-syntax-checked script, and the operator can read about it.
   - *Work:* wire `tests/orchestrator-view.test.js` (unit) and `tests/orchestrator-view-cli.test.js` (e2e) into `test:orchestrator` and the `test` list; add `factory-view.js` to the `lint` `node --check` list; run `node bin/agent-harness.js update .` so the tracked `scripts/qa/factory-view.js` copy matches `templates/`; dispatch the `docs` persona for README/CHANGELOG wording.
   - *QA tier:* `test:wiring` green, `test:orchestrator` green, `lint` clean (the `docs` wording is owned by the docs persona, not the implementer).

## Product concepts applied

- **Observability** — the entire feature is about making the pipeline's hidden state legible in one ordered view. This honors the project's *ideal-state* legibility rule under the **"The 5 UI states"** heuristic in `.agents/memory/product-principles.md`: the ideal state renders running work, queue position, elapsed time, blockers, and health without opening raw JSON.
- **Attention-first** — attention items (approval, pause, failure/quarantine, lander lease) are a first-class section, not buried in queue output. This maps to the **"No dead-ends"** heuristic: the operator can always see what needs them and the recorded reason, then act through the existing workflow and return to confirm.
- **Truthful-empty states** — the view never presents missing data as zero, and never implies an empty factory is healthy. This maps directly to the **"Empty = default"** heuristic and the partial/error arms of the **"The 5 UI states"** rule: missing cost/history/timing is labeled unavailable with coverage/sample counts; an unreadable source is named with a retry path and the last snapshot marked stale.
- **Value maximization rules** — the plan ships the smallest slice that delivers the core outcome first (Slice 1 = the station board), then layers attention, health, and live refresh; anything that does not advance the operator's outcome (a web surface, a new service) is pruned per the intent's "smallest useful surface" recommendation.

## Scope & owned files

Planner's own write (this artifact):

| Path | Owner | Purpose |
|---|---|---|
| `.agents/features/f-133/plan.md` | planner (this dispatch) | value-first plan + contracts |

Implementation scope the orchestrator will grant (listed for enforcement; not written by this planner):

| Path | Kind | Notes |
|---|---|---|
| `templates/scripts/qa/factory-view.js` | new | pure view-model builder + terminal renderer (source of truth) |
| `templates/scripts/orchestrator.js` | edit (thin) | `view` case + usage line + `--watch` arg only; do not grow past the 1000-line quality limit |
| `scripts/qa/factory-view.js` | generated | deployed copy from `node bin/agent-harness.js update .` (tracked) |
| `scripts/orchestrator.js` | generated | deployed copy from update |
| `tests/orchestrator-view.test.js` | new | pure view-model unit tests with fixtures |
| `tests/orchestrator-view-cli.test.js` | new | CLI e2e in a temp repo |
| `package.json` | edit | wire tests into `test:orchestrator` + `test`; add `factory-view.js` to `lint` |

Out of scope / read-only for the implementer: `.agents/qa-plans/F-133.md` (owned by `qa-architect`), `.agents/memory/**`, `.agents/skills/**`, `.agents/rules/**`, `docs/**` and `CHANGELOG.md` wording (owned by the `docs` persona), and any F-131 lifecycle refactor (in this worktree the lifecycle still lives inside `templates/scripts/orchestrator.js` — do not touch it).

## Contracts

- **`factory-view.js` is pure by contract** (mirrors `orchestrator-lib`): `buildView({ rows, jobs, pause, approvals, landLock, events, cost, now })` returns a deterministic view model — no `fs`, no `git`, no clock, no network. `render(view, { ansi })` returns a string. `STATIONS` is the frozen ordered list `["intake","design","implement","verify","land","deploy"]`.
- **View-model shape** (assertable in `--json` and unit tests):
  - `refreshedAt: number`
  - `stations: [{ key, label, items: [Card] }]` in `STATIONS` order; `Card = { feature, phase, state, worker, running: bool, queued: bool, elapsedMs, reason: { code, sentence } | null }`
  - `attention: [{ kind: "approval_required"|"paused"|"failed"|"quarantined"|"lander_stale", feature, reason }]`
  - `health: { window: "7d", windowMs, sampleSize, throughput, medianCycleMs, retries, failures, cost: { status, amount?, currency?, coverage } }`
  - `sources: { board: "ok"|"error", journal: "ok"|"error", events: "ok"|"error", cost: "ok"|"unavailable" }`
  - `empty: bool`
- **Station mapping** (implementer follows): `intake` = a non-archived/non-frozen board row with no non-terminal journaled job for that feature; `design` = phase `design`|`prep`; `implement`/`verify` = those phases; `land` = phase `land` **or** state `landing`|`landed`; `deploy` = phase `deploy` or state `deployed`. Terminal (`done`/`quarantined`) features feed health, not a station lane. `running` = state `admitted`|`running`|`landing`; `queued` = any other non-terminal state.
- **Read-only guarantee (hard rule):** the `view` command and `factory-view.js` may call only the read paths — `store.readState`, `store.readEvents`, `store.readLandLock`, `store.landLockStatus`, `boardRows`. It must never call `store.writeState`, `appendEvent`, `createJob`, `transitionJob`, `updateJob`, `setPause`, `setAimd`, `acquireLandLock`, `releaseLandLock`, or `recordApproval`. An e2e test asserts `state.json`/`events.jsonl` are untouched (absent or byte-identical) after `view`.
- **`orchestrator.js` owns the CLI surface**; `factory-view.js` owns the model + rendering. `orchestrator.js` is the only `consumes` side; `factory-view.js` is the only `owns` side of the view-model contract — one owner, no second renderer.

## Verification strategy

- **T1 unit (`tests/orchestrator-view.test.js`):** fixtures over the pure builder — ordered station placement (intake row without a job → intake lane), queued vs. running flags, each attention kind, a 7-day window with a known median cycle time and retry/failure counts, cost `unavailable` when no attribution vs. `available` when injected, and the five-state output for empty/partial/error sources. No fs/clock in the builder keeps this deterministic.
- **T2 e2e (`tests/orchestrator-view-cli.test.js`):** a temp git repo (the `repo()` pattern in `tests/orchestrator-cli.test.js`) seeds a fake `scripts/backlog.js`, a `store.createJob` journal, and a pause/lease; asserts `view --json` returns the exact model, that `state.json`/`events.jsonl` are not created by a `view` in a fresh repo, that an unreadable board surfaces `sources.board === "error"` with a stale-snapshot note, and that `--watch` re-emits within the 5s bound.
- **Gates the implementer runs:** `npm run test:orchestrator` (after wiring both files in), `npm run test:wiring` (no orphan), `npm run lint` (syntax-checks `factory-view.js`), `npm run test:quick` (no regression to `orchestrator-lib`/`worker`/`store`/`cli`), and `npm run test:product` (this plan's required sections).
- **QA plan:** dispatched to `qa-architect` next — `.agents/qa-plans/F-133.md` + tier assignment; it owns the test-design record and the flow-map closure audit (the `orchestrator view` flow has no cross-codebase siblings; `status`/`why`/`view` are the terminal-only surfaces).

## Dispatch plan (personas → models)

1. `qa-architect → opencode-go/deepseek-v4-pro#high` — author `.agents/qa-plans/F-133.md` (coverage map + tier) after this plan; reads `plan.md` + `intent.md`. Owned: `.agents/qa-plans/F-133.md`, `scripts/qa/tests/**` if needed. Depends on: this plan.
2. `general → opencode-go/deepseek-v4-pro#high` (builder) — implement Slices 1–5 code + tests + wiring. Owned: the implementation-scope table above. Depends on: QA plan (Slice ordering is test-informed).
3. `docs → opencode-go/deepseek-v4-pro#high` — README/CHANGELOG wording for `orchestrator view` (Slice 5 tail). Owned: `README.md`, `CHANGELOG.md`, `docs/**`. Depends on: implementation landed.

## Deferred & risks

- **Cost attribution is partial (intent's open risk).** The view ships with `status: "unavailable"` + coverage by default and only attributes when a session→feature join exists; do not invent a factory-wide cost. A richer per-feature cost join is explicitly deferred.
- **`orchestrator.js` is already over the 1000-line quality limit (~1.3k lines).** The `view` wiring stays a thin switch case + usage line so the change does not grow it further; the bulk lives in `factory-view.js`.
- **Station mapping for the scout/prep phase** is folded into the `design` lane (smallest surface); a dedicated prep lane is deferred and would be a later UX decision.
- **`--watch` in `--json` mode** emits one model per refresh (NDJSON); exact terminal redraw semantics are an implementer detail, but the ≤5s refresh bound and single-shot determinism are hard requirements.
