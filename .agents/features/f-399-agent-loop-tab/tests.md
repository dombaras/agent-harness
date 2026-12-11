# F-399 — tests

status: planned

Intent-level acceptance tests + the minimal tier. Points to
`.agents/qa-plans/F-399.md` (the per-change coverage plan) — never duplicate it.

- A superadmin sees one source-backed verdict, current activity, and last-updated
  time; a non-superadmin is blocked by `requireSuperadmin` on both endpoints.
- The five lanes (run-loop, heal, feedback, nightly, orchestrator) report
  running/paused/idle/unknown and a last result; a failing or stale lane cannot
  render as healthy.
- The timeline is newest-first and names the lane, time, and result; the queue
  shows the next eligible item and its order/blocker without reordering.
- Metrics show value, unit, source, and observation time, or an explicit
  unknown/partial label; the UI never invents a total.
- Deployed environments show an explicit "local telemetry unavailable" state and
  offer no local controls.
- Interventions are confirmation-gated, allowlisted, and only available on a
  local development checkout; canceling executes nothing.
- Hebrew (`he`) renders RTL for lane status, timeline, queue, metrics, and action
  feedback.

Minimal tier: `npm run test:quick` (reader unit tests + typecheck + translation
parity) plus `npm run test:routes` for the live page, then the process battery
(`test:qa-plan`, `test:product`, `test:docs`, `test:wiring`).

## Reference waivers (F-135 import)

These paths are product-relative in the original LibraryOS checkout (ADR 0002 import).
They are intentionally absent in agent-harness; the live equivalents live under `services/board/`.

waived-ref: .agents/qa-plans/F-399.md reason: imported from LibraryOS by F-135 (ADR 0002); product-relative path intentionally absent in agent-harness
