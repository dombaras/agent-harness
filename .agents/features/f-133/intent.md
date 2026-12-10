# F-133 — Factory view: track and visualize the autonomous dev pipeline end-to-end

## Actor(s)

- The solo operator running the agent-harness factory, including when they must approve a high-risk plan or resolve a pause.
- No separate secondary actor is needed; approval and recovery belong to this same operator.

## Need

Understand where every feature is in the intake-to-deploy flow, what is moving or waiting, why it is waiting, and whether the factory is healthy—without piecing together raw status output.

## Outcome

The operator can spot work that needs attention and judge flow and cost from one read-only view, then use the existing workflow to act and return to confirm progress.

## Decisions the view must support at a glance

Show feature work moving through **intake → design → implement → verify → land → deploy**. Intake means eligible board work not yet represented by a journaled job. For each in-flight feature, make its current station and job state clear, with queued work distinct from running work.

The operator must be able to answer:

1. What is running now, in which phase, and which worker/runtime or resource slot is occupied?
2. What is queued, ready, or blocked—and what exact reason explains the wait (dependency, approval, capacity/slot limit, conflict, retry delay, scheduler pause, or lander lease)?
3. What needs human attention now: approval required, scheduler paused, failed or quarantined job, or a held/stale lander lease that needs inspection?
4. Is the factory healthy? Show throughput, cycle time, retries/failures, and observed cost with the measurement window, sample size, and coverage visible. Do not present missing cost or timing data as zero.

## Acceptance criteria

1. **Pipeline coverage:** In one view, every eligible intake row and every non-terminal journaled feature appears at its current station; no in-flight feature is omitted or presented as being in conflicting stages. The stages are visibly ordered from intake through deploy.
2. **Actionable status:** Every queued, ready, paused, retry-waiting, failed, or quarantined item has a human-readable state and a specific reason when one is recorded. Active work shows its phase and worker/resource; cards show elapsed phase time or the best available timestamp.
3. **Attention-first scan:** Approval requirements, scheduler pauses, failures/quarantine, and lander lease conditions are called out separately from ordinary queueing. The operator can identify the affected feature and reason without running a separate `why` query.
4. **Factory health:** For a stated rolling seven-day window, show completed-feature throughput, median cycle time from first journaled enqueue to terminal `done`, retry attempts, and failures. Show observed provider cost for the same window when it can be attributed; otherwise label it unavailable and show coverage/sample counts rather than inventing a value.
5. **Fresh and read-only:** Show when the view was last refreshed. A refreshed/live view reflects a newly journaled transition within one refresh cycle (at most five seconds in live mode). Viewing or refreshing changes neither orchestrator state nor its event journal.
6. **Clear next step:** For an empty or blocked view, explain what the operator can do next using the existing workflow; the view itself does not approve, resume, retry, enqueue, or land work.

## User journey

```mermaid
flowchart TD
    A[Operator opens factory view] --> B[Read board, job journal, and available health observations]
    B --> C{Sources readable?}
    C -- No --> D[Show error and last good snapshot as stale, if available]
    D --> E[Operator retries refresh]
    E --> B
    C -- Yes --> F{Any active or eligible work?}
    F -- No --> G[Show empty factory state and point to existing intake workflow]
    G --> Z[Operator leaves or returns later]
    F -- Yes --> H[Show ordered station lanes and health summary]
    H --> I{Needs human attention?}
    I -- No --> J[Operator checks flow and health at a glance]
    J --> K[Refresh to confirm new journaled movement]
    K --> H
    I -- Yes --> L[Inspect affected feature and its recorded reason]
    L --> M[Use existing workflow outside the read-only view]
    M --> N[Refresh and verify the feature moved or remains blocked]
    N --> H
    H --> P{Some telemetry or history missing?}
    P -- Yes --> Q[Show available data and mark missing measures unavailable]
    Q --> I
    P -- No --> I
```

## The 5 UI states

1. **Ideal:** Ordered intake-to-deploy lanes contain multiple features. Running work, queue position, elapsed phase time, blockers, attention items, and the seven-day health summary are legible without opening raw JSON.
2. **Empty factory:** No eligible intake rows or in-flight jobs. Say that there is no active factory work and point to the existing intake workflow; do not imply that zero work proves the system is healthy.
3. **Loading:** Show a contextual “refreshing factory state” indicator (not a blank screen) and retain the last successful snapshot with its timestamp where possible.
4. **Partial:** Render the data that is available, including a single feature without special distortion. Mark missing history, cost attribution, or other measures as unavailable with coverage/sample counts; never turn missing data into zero.
5. **Error:** Show which source could not be read and offer one clear retry/refresh path. Preserve the last successful snapshot as explicitly stale when available; do not silently present it as current.

## Smallest useful surface

**Recommendation: a terminal view** — the operator already runs the factory there, and an ordered, read-only station board can replace raw JSON without introducing a separate web surface or service. This is a product recommendation, not an implementation commitment.

## Open risk

The orchestrator journal records job transitions and attempts, but cost may require joining observed provider-usage telemetry. If that attribution is incomplete, the view must expose the gap and coverage rather than claim a complete factory cost.
