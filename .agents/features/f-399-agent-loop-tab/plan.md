# F-399 — plan

status: planned

## Value-first sequence

1. **Server truth first — the five-second answer** (serves the operator's
   "is the loop healthy and what is it doing right now?" need): author the
   `lib/agent-loop.ts` reader and `GET /api/admin/agent-loop` so one source-backed
   verdict, current activity, and last-updated time exist before any UI is built.
   Missing/stale lanes degrade to `unknown`/`attention`, never a false healthy.
2. **Open the tab and read it** (serves the actor's outcome in the intent): add
   the `/agent-loop` page, the `AgentLoopPanel` with lanes, timeline, queue, and
   metrics, the sidebar entry, and en/he strings. The high-frequency verdict and
   activity render first; detail is progressively disclosed.
3. **Bounded, safe interventions** (serves "act only when permitted"): add the
   action route and confirmation-gated buttons for pause/resume and the feedback
   kill switch. Unavailable outside local development with the reason shown.
4. **Prove it and land** (serves trust): hermetic reader tests for populated,
   deployed, malformed, paused, and kill-switch fixtures, then the standard gates.

## Product concepts applied

- **Single-pane operational health for the owner** (`.agents/memory/product-principles.md`):
  one tab answers the loop-health question instead of stitching together heal,
  feedback, nightly, orchestrator CLI output, and JSON artifacts.
- **Trust signals over vanity metrics**: every lane names its status and last
  result; missing or stale data is labeled, and health/cost metrics expose value,
  unit, source, and observation time or say "unknown/partial".
- **Value-led sequencing**: the verdict and current activity ship first; the
  timeline, queue detail, provenance, and secondary controls follow.
- **Complete 5 UI states with actionable recovery**: loading skeletons, error +
  retry, empty-with-hint, ideal/partial lanes, and the deployed limitation state.
- **RTL-first Hebrew & English layout**: logical edge/spacing utilities keep he
  direction-aware for lanes, timeline, queue, metrics, and controls.

## Reference waivers (F-135 import)

These paths are product-relative in the original LibraryOS checkout (ADR 0002 import).
They are intentionally absent in agent-harness; the live equivalents live under `services/board/`.

waived-ref: lib/agent-loop.ts reason: imported from LibraryOS by F-135 (ADR 0002); product-relative path intentionally absent in agent-harness
