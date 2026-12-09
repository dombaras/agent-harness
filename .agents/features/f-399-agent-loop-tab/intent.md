# F-399 — Superadmin Agent loop tab

status: proposed

## Actor(s)

The LibraryOS superadmin/operator who runs the autonomous development loop on
the local development machine. They are responsible for keeping the harness
healthy and intervening safely; members are not users of this operational tab.

## Need

“Is the harness loop healthy and what is it doing right now?” Today the operator
must piece together heal, feedback, nightly, orchestrator CLI output, and JSON
artifacts. They need one trustworthy view of the whole loop and bounded controls
when it needs attention.

## Outcome

From one top-level superadmin “Agent loop” tab, the operator can answer that
five-second question, see what work is next, understand recent changes and
health/cost, and use only approved safe interventions. On UAT/production the
tab clearly says local telemetry is unavailable rather than implying health.

Apply **Single-pane operational health for the owner**, **Trust signals over
vanity metrics**, and **Value-led sequencing**: surface actionable health and
current work first, with details progressively disclosed.

## Acceptance criteria

- A superadmin can open “Agent loop” as a top-level tab; a non-superadmin cannot
  access its data or controls.
- The first view shows one source-backed overall verdict and the current activity
  (or explicitly “idle” / “unknown”), plus its last-updated time. A reported
  failure, stale source, or missing required lane is never presented as healthy.
- Separate lanes show the auto-resume runner/run-loop, heal, feedback triage,
  nightly QA, and feature orchestrator queue. Each lane identifies running,
  paused, idle, or unknown status and its last result; missing data is marked,
  not guessed.
- A newest-first recent activity timeline includes available lane transitions,
  failures, and feature landings, with time, lane, and result. An unavailable
  source is identified rather than silently omitted.
- The work queue shows the next eligible work and its order; blocked work shows
  the existing blocker/status. The tab does not reorder or reinterpret the
  underlying queue.
- Health and cost metrics show their value, unit, source, and observation time
  when available. Missing or partial measurements are explicitly labeled
  unknown/partial; the UI does not invent totals.
- Pause/resume, kill switch, retry, and queue actions are offered only to an
  authorized superadmin when the development environment, local target, and
  existing policy permit that action. Otherwise the action is unavailable with
  the reason. Disruptive actions require a confirmation naming the target and
  effect; canceling executes nothing.
- Every intervention maps to an existing fixed CLI action with structured,
  allowlisted arguments. The tab offers no arbitrary command or free-text
  process spawn, and reports the observed action result.
- A fully observed healthy loop renders a complete ideal state. Loading uses
  contextual skeletons; an empty artifact set explains the missing local data
  and offers a safe refresh/retry; errors show a user-visible retry; partial
  sources remain visible with per-lane gaps; UAT/production show an explicit
  “local telemetry unavailable” state and no local controls.
- Hebrew (`he`) renders in RTL: direction-aware ordering and alignment remain
  readable for lane status, timeline, queue, metrics, and action feedback.
- The high-frequency overall verdict/current activity are prominent; detailed
  timeline entries, metric provenance, and secondary actions can be disclosed
  without hiding the five-second answer.

## Boundaries

- In scope: a local-filesystem read view spanning run-loop, heal, feedback,
  nightly QA, and the feature orchestrator queue; status, timeline, queue,
  health/cost, and safe controls; explicit unavailable behavior outside local
  development.
- Out of scope: database schema or persisted events; arbitrary command
  execution; changing loop policy semantics, risk tiers, or queue rules;
  presenting local filesystem telemetry as available on UAT/production.

## Open questions

- Which existing artifact is authoritative for each lane, and what freshness
  windows and refresh cadence should identify stale data?
- Which cost measures and units are reliably available from local artifacts, and
  how should unavailable measurements be explained?
- What exact existing CLI actions and policy checks are supported for each
  control, including queue actions and their confirmation copy?
