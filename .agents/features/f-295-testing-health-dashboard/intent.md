# F-295 — Superadmin Testing Health Dashboard

## Actor(s)

- **Super Admin (owner/operator):** monitors the development versions and testing process, and decides when a failure needs investigation or a release should wait.
- **Deployment/runtime operator:** views the same dashboard on a deployed Vercel environment, where developer-machine test artifacts may not exist.

## Need

The superadmin needs one trustworthy, quickly scannable view of the testing system: what testing layers are running now, the most recent known result for each layer, when that result was recorded, and what failed. They need current activity and historical state kept visibly separate so an old pass is never mistaken for a test that is running now. They also need to understand when the dashboard cannot access local-only evidence rather than seeing an empty or misleading success state.

## Outcome

The superadmin can open Testing health and immediately answer: **What is running now? What was the last state of each testing layer? What needs attention?** The dashboard preserves confidence by showing freshness, phase-level failures, and a visible limitation message when the deployed environment cannot read developer-machine artifacts. It supports the product principle of single-pane operational health: the operator can act before defects erode member trust.

## Acceptance criteria

**Information and separation of states**

1. The dashboard identifies the testing layers it reports (static/unit, API, routes, web E2E, and device E2E) and presents each layer's current activity separately from its last recorded result.
2. For **currently running** work, the dashboard shows a clear running/inactive status and enough freshness context (for example, started or last-updated time) for the superadmin to distinguish active work from stale evidence.
3. For **last state**, each available layer shows its latest verdict, recorded time, and relevant duration; failures expose the affected phase and actionable failure detail without requiring the operator to infer it from a global badge.
4. The overall view does not label a layer as currently healthy merely because its last recorded run passed. A last-pass result and no active run remain visibly distinct.
5. The dashboard remains useful with one or several layers missing: available layers retain their last state, while unavailable layers are explicitly marked unavailable or unknown.

**Five UI states**

6. **Ideal:** when current-run metadata and a recent completed run are available for all layers, the dashboard presents the full layer-by-layer status, freshness, durations, and failure details in a scannable hierarchy; active work is visually distinct from historical results.
7. **Empty:** when no testing evidence or live-run metadata exists, the dashboard explains that no testing status has been recorded yet, distinguishes “not observed” from “passing,” and provides a clear next step to run or refresh testing status.
8. **Loading:** while status sources are being read, the dashboard shows contextual skeletons for the summary and layer rows/cards; it does not show blank space or transient “healthy” values.
9. **Error:** when the status request fails, the dashboard shows a user-visible explanation, preserves any independently available status if possible, and offers a single clear Retry action. It never fails with a blank screen or console-only warning.
10. **Partial:** when only some layers or only one side of the current/last-state split is available, the dashboard shows the known information, labels each missing portion as unavailable or not observed, and explains the limitation without blocking the rest of the view.

**Deployed-environment degradation**

11. On Vercel, where developer-machine files and local serve records are absent, the dashboard detects that local artifacts are unavailable and displays a prominent, understandable limitation state (for example, “Local testing telemetry is not available in this deployed environment”).
12. In that deployed condition, the dashboard never fabricates passing/running values, silently treats missing files as an empty test suite, crashes, or leaves an indefinite loader. It remains navigable and identifies which status information is unavailable and what the superadmin can do next.

**Operational clarity and accessibility**

13. Failure and unavailable states use plain, action-oriented language and distinguish a test failure, a stale result, a test not observed, and telemetry unavailable; color is not the sole status signal.
14. The primary summary supports a fast scan, while detailed phase failures and run evidence are progressively disclosed so the superadmin can move from overview to diagnosis without losing the current-versus-last distinction.
15. The experience follows the existing superadmin web conventions, supports keyboard access and RTL-safe layout, and keeps every non-ideal state on a clear path to refresh, investigate, or run testing.
