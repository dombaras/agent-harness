# F-138 — Console agentic-loop control center · tests

owner: qa-architect · maps the acceptance criteria in `.agents/features/F-138/intent.md` to executing tests/smoke.

## Acceptance → test mapping

| # | Acceptance criterion (intent.md) | Verifying assertion | Tier / command | Status |
|---|---|---|---|---|
| 1 | Intake shows eligible, not-yet-taken rows (id + board kind); empty → add-work CTA; loading state; read-failure → error + retry; single row legible | intake projection test: eligible open/queued/inprogress rows → `factory.intake.rows` with `boardKind`/`boardPriority`/`task`; journaled/archived/frozen excluded; rows undefined → `available:false` + "could not be read" note | unit — `npx tsx --test src/lib/agent-loop.test.ts` | green (17/17) |
| 2 | Take into factory → same id in factory at new state, no longer untaken; result or useful failure | actions-route smoke: `orchestrator-take` with F-<n> → 200 `{ok}` (or 422 refusal, never silent success); refreshed GET no longer lists the id in intake | runtime smoke — `POST /api/console/agent-loop/actions` | pending (smoke) |
| 3 | Attention → applicable Approve/Requeue on same id, refresh + clear feedback | actions-route smoke: `orchestrator-approve`/`orchestrator-requeue` with F-<n> → 200 `{ok}` or 422; UI attention list renders buttons, not bare CLI text | runtime smoke | pending (smoke) |
| 4 | Autonomy on/off shown; runner advancing/idle/stopped/unknown; unavailable controls disabled with reason; no false runner-active claim | enablement test: `enabled` true/false → `runner` `advancing`/`stopped`, pause/resume `available` gated on `enabled` with "autonomy is off" reason | unit — `npx tsx --test src/lib/agent-loop.test.ts` | green (17/17) |
| 5 | Preview next pick → feature + why, or why none; does not take/start | preview test: `buildOrchestratorArgv("orchestrator-preview", null) === ["plan","--json"]` (read-only, no feature); smoke: preview → 200 + rendered rows | unit (console-orchestrator suite) + smoke | green (unit) / pending (smoke) |
| 6 | Spend limits shown before unattended; missing limit → explain + keep unattended unavailable; disabled control doesn't start | budget test: `budget.configured` + `perRunUsd`/`monthlyUsd` from fixture; no config → `configured:false` + explanatory note | unit — `npx tsx --test src/lib/agent-loop.test.ts` | green (17/17) |
| 7 | Same feature id links board row ↔ factory item both directions | cross-link smoke: the DevelopmentPanel focus effect opens the requested row; board row dialog shows factory stage | runtime UI smoke | pending (smoke) |
| 8 | Board kind and factory stage/state distinct + consistent labels; ready ≠ factory-queued | intake-kind/station labels render distinctly; intake item carries `boardKind` + factory `phase:"intake"` (asserts both, never conflated) | unit (agent-loop intake assertions) + UI smoke | green (unit) / pending (smoke) |
| 9 | Every empty/loading/error/partial state explains itself with a next step; no false claims | five UI states smoke: empty CTA, loading, error+retry, partial (intake degraded), populated — each with explanation + next step | runtime UI smoke | pending (smoke) |

## Tier summary

- **Unit (17/17, already green):** intake projection, enablement/runner/budget/controls,
  nextReason, action allowlist/argv/JSON — `cd services/board && npx tsx --test src/lib/agent-loop.test.ts src/lib/console-orchestrator.test.ts`.
- **Static (green):** `cd services/board && npm run lint` (i.e. `tsc --noEmit`) — UI tree compiles.
- **Runtime smoke (pending, owned by qa-runner):** dev-server GET snapshot + one
  preview (200) + one take refusal (422) + malformed JSON (400) + the five UI states.
  See the `## Handoff to qa-runner` section of the QA plan
  (`services/board`-adjacent plan at `.agents/qa-plans/F-138.md`) for exact steps and
  the dev-DB/token prerequisite (bounded waiver only if the environment cannot provide them).

## Coverage note

The lib contract is fully covered by committed unit suites; the two API routes and
the UI tree have no hermetic unit harness in the board service (its test script runs
only `tsx --test src/lib/*.test.ts`), so their runtime assertion is the dev-server
smoke above — not a static scan. No new progression test file is required: authoring
one would demand either editing product code (exporting the route's `factoryRows`
projection) or adding a React/route test runner (new dependencies), both out of
scope for this change.
