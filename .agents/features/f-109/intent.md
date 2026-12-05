# F-109 — observe CI/UAT instead of staying blind

## Actor(s)

- The operator who installed `heal init` and expects the health answer to cover
  CI and UAT, not just nightly/gate/doctor.

## Need

`ci` and `uat` are enabled sources in the 0.9.0 policy, but nothing runs their
producers. `heal sources` says `unobserved` forever and `heal status` can never
report them red — the same blind-loop failure F-081 documented.

## Outcome

An installed repo refreshes the CI/UAT observation artifacts on the existing
heal timer, at most once per half-TTL. A producer that cannot observe (no `gh`,
no network, UAT unconfigured) writes nothing and is reported, so absence stays
`unobserved`, never `healthy`.

## Acceptance criteria

- Given a missing or stale `ci`/`uat` artifact and the source enabled, a
  `heal run --refresh-sources` pass runs that producer within a 30 s bound.
- Given a fresh artifact (younger than half the source TTL), the producer is not
  run again.
- Given a failed producer, no artifact is written and the pass reports it.
- `heal init` renders the timer with `--refresh-sources`.

## Boundaries

- In scope: the two shipped producers, the run flag, the timer unit.
- Out of scope: new sources, network retries, repair behavior, thresholds.
