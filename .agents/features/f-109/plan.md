# F-109 — plan

## Value-first sequence

1. **Make the observation possible.** `heal run --refresh-sources` produces the
   enabled CI/UAT artifact before ingest, so the existing readers finally have
   input; the first value is an honest `observed` instead of a permanent
   `unobserved`.
2. **Keep it bounded and honest.** Refresh only when the artifact is missing or
   older than half its TTL; one 30 s producer call per source; a failure writes
   nothing and is surfaced in the pass output. No retry storm, no fake green.
3. **Wire the existing scheduler.** `heal init` adds the flag to the one timer
   it already installs. No second scheduler, no new daemon.

## Product concepts applied

- **Trust before autonomy:** the loop observes before it acts; failure stays
  visible as `unobserved`.
- **One control plane:** the existing heal timer and policy remain the only
  scheduler and source list.
- **Honest capability:** a producer that cannot observe is reported, not hidden.

## Steps

1. `templates/scripts/heal.js` (+ deployed): `PRODUCERS`, pure
   `producerRefreshPlan`, bounded `refreshProducerArtifacts`, `--refresh-sources`
   in `run`, and pass output.
2. `templates/scripts/qa/heal-init.js` (+ deployed): timer ExecStart carries
   `--refresh-sources`.
3. Tests: hermetic plan/spawn test in `tests/heal.test.js`; unit-file assertion
   in `tests/heal-deploy.test.js`.
4. Docs: `docs/self-healing.md` marks ci/uat implemented and documents the flag;
   `CHANGELOG.md` entry.

## Risks & rollbacks

- A `gh` outage adds a failed producer result but writes nothing; the loop stays
  `unobserved` and never fabricates a green.
- Half-TTL gating caps producer calls (≈8/day for CI/UAT at 6 h TTL).
- Rollback: drop `--refresh-sources` from the unit; `heal run` behavior is
  otherwise unchanged.

## Out of scope

- New sources, network retries, repair changes, threshold changes, auto-land.
