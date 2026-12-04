# F-080 — intent

## Actor

The operator of a repo that deploys agent-harness (and the agent sessions that
read `orient` / `heal status`).

## Need

Trust that the self-healing loop is actually observing the repo. Before F-080 the
loop reported `healthy` while producing zero observations: watched artifacts had
no producers, the timer ran `watch` only, the schedule was never installed, and
the policy declared sources (`ci`, `uat`, `session`) that no reader handled.

## Outcome

A repo can only report healthy when it has a fresh, valid observation; every
configured source is backed by a real producer and reader; a real red gate or
drift event becomes exactly one board row (deduped, not replayed after green);
and a per-repo timer install keeps the loop running without hand-written units.

## Acceptance criteria

- `heal status` reports `unobserved` / `stale` / `invalid` instead of a vacuous
  `healthy`, and `orient` surfaces the same truth.
- `heal sources` shows, per configured source, the reader, the producer on disk,
  and the last artifact/signal timestamps.
- `test:sources` fails when the shipped policy declares a source with no
  registered reader or producer; planned sources must be explicit.
- `run-gates` appends gate events; a failing gate flows through `heal watch` to
  one deduped board row and a KPI sample; a green rerun stops replay.
- `heal init` installs isolated per-repo systemd user timers (heal, doctor,
  nightly) and is idempotent; two repos do not share state.
- The producer -> reader -> board -> report path is proven by an E2E test, not
  hand-written fixture artifacts.
