# F-138 — Console agentic-loop control center · Plan

## What this feature gives the operator

Today the superadmin console splits work into two worlds that never meet: the
**Board** tab edits backlog rows, and the **Agent Loop** tab reads the
orchestrator's journal. Nothing hands a board row to the loop, the loop can't
pick one up on its own, and the web factory even says its Intake station is
"unavailable" while the CLI factory happily renders those same rows. The
operator's mental model — "assign work here, it flows there" — is not just
unbuilt, the UI contradicts it.

This feature closes that gap into **one truthful Work lifecycle** the operator
can see end to end:

```
Board (Open) ──Take into factory──▶ Intake ─▶ Design ─▶ Implement ─▶ Verify ─▶ Land ─▶ Deploy
      ▲                                   │
      └──────── board status + job ───────┘     (one row, two views, same id)
```

The operator can: hand a row to the factory, approve or requeue work at each
gate, see whether autonomy is actually on and whether the runner is alive,
preview what the loop will pick next and why, see a spend guard before letting
it run unattended, and trace the same feature id across Board and Agent Loop.

## The primary actor

The superadmin **operator** of a harness project (the reviewer's `superadmin`),
whose job is to feed work in and supervise autonomous execution. Success means
they never have to open a terminal or guess which "queued" they are looking at.

## Product concepts applied

The project's `product-principles.md` still has `Actors` and `Product concepts`
marked `_TODO_`, so this plan leads with the concrete heuristics that are
actually written down, and names the durable ideas as proposals for the
product-manager to confirm in `intent.md`:

- **No dead-ends** (from the heuristics) — every empty, idle, or OFF state
  states the next step and offers the control inline. Never say "start a run"
  without a button, and never show a Pause button that writes to a switched-off
  queue.
- **The 5 UI states** — the Intake station and the factory must handle empty
  (with CTA), loading, error (retry), and *partial* (board read fails → intake
  degrades to "unavailable" without breaking the rest of the snapshot).
- **Progressive disclosure** — the high-frequency action (Take into factory) is
  one tap; approve/retry/requeue live in the attention list; preview-run sits
  behind Run as a secondary step.
- **Empty = default** — a fresh project with an empty board is a primary design
  target, not an edge case: "Add a row on Board → Take it into the factory."
- **Truthful partial data** (proposed concept) — cost, runner status, and
  next-pick reason render as "unknown"/"unavailable" rather than a fabricated
  or inert metric. A false "Control applied" erodes trust; honesty is the
  product.
- **One id, one lifecycle** (proposed concept) — the same `F-<n>` id is the
  single trace from board row to factory job; the loop's feature id selects the
  board row, and the row dialog shows the factory state.
- **Value-maximization rules** — smallest slice that delivers the core outcome
  first; order by user value, not by tech convenience.

## The six slices, in value-first order

Each slice states what the operator gets (value), what they can see/do to know
it's real (acceptance), what it builds on, and how we prove it.

---

### Slice 1 — F-138 · Feed the board into the factory Intake station (P1)

**User value.** The Intake station is the front door of the factory. Today it is
hardcoded "unavailable" even though the console already has the board data and
the CLI renders intake. This slice makes the door open: the operator sees the
same open/queued/in-progress board rows the CLI factory shows, so they get an
immediate answer to "how do I feed work in?" — without any new infrastructure.

**Observable acceptance.** Opening the Agent Loop tab with board rows present
shows those eligible, not-yet-journaled rows as cards in the Intake station,
each carrying its board kind and priority. With an empty board, Intake shows a
first-run prompt pointing at the Board tab. If the board can't be read, Intake
says "rows could not be read" and everything else still loads.

**Depends on.** Nothing — this is the read-only foundation. (The projection
logic and the route wiring for this slice are already drafted in the worktree,
unverified.)

**Verification.** Pure unit tests that eligible board rows project into the
Intake lane and journaled rows are excluded (tier 1, `test:quick`); a route test
that the agent-loop endpoint returns the intake rows and degrades gracefully on
a board failure (tier 3, `test:api`).

---

### Slice 2 — F-139 · Take into factory (P1)

**User value.** This is the bridge moment: the operator can actually hand a
board row to the loop. One tap on a row claims it, creates the worktree, and
turns it into a factory job — the same thing today only possible by typing an
`orchestrator take` command in a terminal. Board status and factory job move
together, ending the two-queues confusion.

**Observable acceptance.** An "Take into factory" button appears on Open and
Queued rows. Pressing it creates the job, and the refreshed view shows that row
in the factory at its first station with the board row marked in progress. An
invalid or already-claimed row returns a clear refusal (not a silent success).

**Depends on.** Slice 1 (you take a row the Intake shows). The "mark ready"
board action keeps its own, clearly relabelled meaning so it cannot be confused
with taking.

**Verification.** Pure tests on the argument builder (feature id validated to a
strict `F-<number>` shape, no free text, bounded timeout) and a route test that
the take action delegates and returns the refreshed job, plus a refusal path
(tiers 1 + 3). Because this action spawns the orchestrator CLI — a deliberate,
documented exception to the no-spawn rule — it is also flagged for security
review (tier 6, `test:security`).

---

### Slice 3 — F-140 · Approve / requeue / retry — actionable attention (P2)

**User value.** A control center that tells you to copy a command into a
terminal is not a control center. Today's attention items are strings; this
slice turns them into buttons so the operator can approve a plan, retry a failed
step, or requeue work directly, then see the refreshed snapshot. This is what
makes supervised autonomy actually operable gate by gate.

**Observable acceptance.** Attention items render as buttons (Approve, Retry,
Requeue, Release quarantine) instead of command text. Each maps to one
allowlisted action and returns the refreshed state. The command text remains
available as a copy affordance, not the primary control.

**Depends on.** Slice 2 (rows must exist in the factory to have attention
states).

**Verification.** Argument-builder tests for the approve/requeue actions
(feature id validation, tier 1); route tests for each action's success and
refusal paths (tier 3); a page-render test that the panel shows buttons, not
bare text, when attention items exist (tier 2).

---

### Slice 4 — F-141 · Show autonomy status, runner liveness, and next-pick preview (P2)

**User value.** "Fully autonomous" is only trustworthy if the operator can see
it is actually on, that a runner is alive, and what the loop will do next and
why — before letting it go. Today the tab shows a snapshot and a Pause button
even when the orchestrator is switched off, so a click can report "Control
applied" with no effect.

**Observable acceptance.** The tab shows an honest enablement state: "Autonomy
on/off" with the path to the setting, and a runner state (advancing / idle /
stopped) that reflects a real runner, not an inference. Pause/Resume is disabled
with a reason when autonomy is off. The "next pick" is shown as "F-123 — P1,
unblocked, queued 2h" (id, priority, why, how long), and a **Preview run**
(dry-run) button sits before Run.

**Depends on.** Slice 2 (jobs exist for the runner to advance and the preview to
reason about).

**Verification.** Reader tests that enabled/runner/next-reason fields are
computed from the orchestrator flag and job state (tier 1); a render test that
controls are disabled with a reason when off and the preview button is present
(tier 2).

---

### Slice 5 — F-142 · One vocabulary + row ↔ job cross-link (P3)

**User value.** The operator can't reason about progress while the same word
"queued" means two different things, and can't answer "what happened to F-123?"
This slice unifies the words and links the two views so the same feature id is
traceable from board row to factory job in both directions.

**Observable acceptance.** A row shows both chips — board kind **and** factory
state (e.g. "In progress" + "implement · running"). Board "Queued" is relabelled
so it can't be confused with the orchestrator's "queued". The loop's feature id
selects the board row, and the row detail dialog gains a Factory section
(station, state, worker, elapsed, last event).

**Depends on.** Slices 1 + 2 (both id spaces must exist to link them).

**Verification.** View-model tests for the dual-chip rendering and the label
change (tier 1); render tests that the loop feature id opens the row and the
detail dialog shows the factory section (tier 2).

---

### Slice 6 — F-143 · Spend guard (P3)

**User value.** Autonomy without a visible spend guard is the main reason an
operator won't let the loop run unattended. This slice shows attributed cost
where it exists and requires an explicit budget acknowledgement before "Run
autonomously", so supervision has a cost answer.

**Observable acceptance.** A spend card shows 7-day attributed cost and the
per-run budget. Where attribution is missing, it says "cost unavailable — cannot
run unattended" rather than an inert metric. The "Run autonomously" action
requires an explicit budget acknowledgement first.

**Depends on.** Slice 4 (the spend guard gates the same "run autonomously" whose
enablement and preview that slice surfaces).

**Verification.** Reader tests for the budget fields and the "cannot run
unattended" fallback (tier 1); render tests for the spend card and the
acknowledgement gate (tier 2).

---

## Order & dependencies

| # | Slice | Priority | Hard deps | Why this order (value) |
|---|-------|----------|-----------|------------------------|
| 1 | F-138 intake | P1 | — | See the work first; answers "how do I feed it in" |
| 2 | F-139 Take | P1 | F-138 | The one-tap bridge; the core "assign here, flows there" |
| 3 | F-140 attention actions | P2 | F-139 | Levers to supervise work gate by gate |
| 4 | F-141 enablement/runner/preview | P2 | F-139 | Trust autonomy: is it on, alive, and what's next |
| 5 | F-142 vocabulary/cross-link | P3 | F-138, F-139 | Trace the same id across both worlds |
| 6 | F-143 budget | P3 | F-141 | The spend guard on the autonomy F-141 exposes |

The P1 pair is the minimum shippable core (see + hand a row over). P2 layers
supervision and trust. P3 rounds out traceability and cost.

## Out of scope (explicit)

- **No CLI changes.** The orchestrator CLI and its factory view are the correct
  reference; this feature consumes them, it does not modify them.
- **No new persistence or schema.** Reuses the existing board reader and
  orchestrator store; no database or tenancy changes.
- **No board service changes.** The shared board/backlog data model is untouched;
  only the console's projection of it.
- **No new autonomy policy.** The orchestrator stays OFF by default; this feature
  surfaces and honours the flag, it does not flip the default.
- **No arbitrary execution.** The only spawn is the four allowlisted allocation
  actions (`take`/`approve`/`requeue`/`preview`) with a validated `F-<n>` id and
  bounded timeout — a documented, scoped exception.
- **No native/mobile work.** The console is web-only; mobile ergonomics heuristics
  do not drive this feature.
- **No production deployment automation.** Land/Deploy are supervised via the
  existing actions, not new pipeline work.
- **Not authored here:** `intent.md`, `scope.md`, `tests.md`, and the QA plan are
  owned by their respective personas (product-manager, system-architect,
  qa-architect).

## Verification summary

Per slice: tier 1 (`test:quick`) for pure logic, tier 2 (`test:routes`) for
render, tier 3 (`test:api`) for the endpoints, and tier 6 (`test:security`) for
the spawn actions. Before finalize, the full battery (`test:verify`) plus the
harness gates must pass: `test:product` (doc chain under `.agents/features/F-138/`),
`test:qa-plan` (a covering `.agents/qa-plans/F-138.md` for every touched code
path), `test:wiring` (no orphaned tests), and `test:docs`.

## Current state (truthful, at authoring)

Backend foundation is already drafted in this worktree but unverified:
`agent-loop-factory.ts` (intake projection), `agent-loop.ts` (reader fields),
`route.ts` (board rows passed in), `actions/route.ts` (allocation actions), and
a new pure contract module. Remaining: UI wiring for all six slices, tests, the
feature doc chain, and the QA plan. The Agent Loop panel is still ~824 lines and
should be split (extract the factory section) rather than grown.

## Risks & handoffs

- **Security** — the spawn exception in slice 2/3 must pass `test:security` and a
  `security-engineer` review (spawn with a validated id, bounded timeout, no free
  text, project-root scoping).
- **The two-factory fork** (P4: one home per fact) — the web view and CLI factory
  view drift because they implement the same concept twice. The durable fix (a
  shared pure builder) belongs upstream in the harness `templates/`; this feature
  keeps them in sync for now and flags the upstream follow-up.
- **Vocabulary change is user-facing** — renaming board "Queued" touches other
  surfaces; confirm the new label with product before it ships.
- **Cost attribution may not exist yet** — the spend card must degrade honestly
  ("cannot run unattended"), not show a placeholder number.
- **Docs chain + QA plan** — `test:product` and `test:qa-plan` will fail until
  the sibling personas author `intent.md`, `scope.md`, `tests.md`, and
  `.agents/qa-plans/F-138.md`.
