# F-124 — intent

status: proposed

## Actor(s)

The harness operator (and any agent) who reads `heal status` / `orient` to decide whether the repo needs attention.

## Need

A signal that can no longer occur — because the test phase is explicitly out of scope — must not keep the health indicator permanently red. Today one stale `device-e2e` failure makes every status read look blocked and trains the operator to ignore it.

## Outcome

When nightly explicitly reports the mobile tier is absent, the old device-e2e failure closes with a "not applicable" outcome, and status shows only signals the loop can still act on.

## Acceptance criteria

- A pass report whose `skipped` entry is exactly `mobile-e2e tier not present` resolves the matching older nightly failure.
- A generic skipped phase (or any other reason) still resolves nothing.
- The closed outcome names why (not applicable), not "passed".
- The next `heal run --no-repair` closes `heal-nightly-456109be` and `heal status` returns to no open device-e2e signal.

## Boundaries

- In scope: nightly resolution handling and its close reason.
- Out of scope: installing Android tooling, adding a mobile e2e tier, changing other sources.

## Open questions

- None.
