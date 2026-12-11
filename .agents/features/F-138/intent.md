# F-138 — Console agentic-loop control center

## Actor(s)

- The primary actor is the project superadmin operating the Board and Agent Loop views in the console.
- The autonomous runner is a system actor whose enablement and activity the operator needs to supervise.

## Need

The operator needs one clear path to move a board feature into the factory and supervise its progress without switching to a terminal or guessing whether autonomy is enabled, what it will pick next, or what it may spend.

## Outcome

The console presents one traceable lifecycle for each feature: the operator can find it at Intake, take it into the factory, respond to attention requests, and understand the runner, next pick, and spend guard. Board status and factory progress are visible together without confusing one lifecycle's words for the other's.

## Acceptance criteria

- When board data is available, Intake shows eligible, not-yet-taken board rows with their feature ID and board kind. With no eligible rows, Intake explains how to add or ready work on the Board; while loading it shows a loading state; on a read failure it shows an error with a retry action; and a single row remains legible.
- The operator can click **Take into factory** on an Intake row. On success, that same feature ID appears in the factory with its new state and is no longer offered as untaken Intake work; the console shows the result or a useful failure instead of implying success.
- When a factory item needs attention, the operator sees an applicable **Approve plan** or **Requeue** action on that item. Clicking it applies the action to the same feature ID and refreshes the visible state with clear success or failure feedback.
- The console shows whether autonomy is enabled and reports runner liveness as advancing, idle, stopped, or unknown from the available status. When autonomy is disabled, unavailable controls are visibly disabled with a reason; the console does not claim that a runner is active based only on stale evidence.
- The operator can click **Preview next pick** and see the feature the runner would select and why, or see why there is no eligible pick. Preview does not take a feature or start a run.
- Before unattended work can run, the operator sees the configured per-run and monthly spend limits and must acknowledge them. If a required limit is missing or spend cannot be verified, the console explains why and keeps unattended execution unavailable; clicking a disabled control does not start work.
- The same feature ID links the Board row and factory item in both directions: opening a factory item identifies or opens its Board row, and the Board row's factory detail identifies its factory stage/state (or clearly says it has not been taken).
- Wherever a feature appears in both views, its board kind and factory stage/state are shown as distinct, consistent labels. In particular, a board row marked ready is not labeled in a way that can be mistaken for a factory job waiting in the factory queue.
- Every empty, loading, error, and partial state leaves the operator with an accurate explanation and a next step; no state claims that work was queued, approved, running, or saved unless the visible feature state reflects that change.
