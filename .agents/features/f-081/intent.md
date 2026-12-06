# F-081 — intent

## Actor

A harness operator (or an autonomous orchestrator session) closing a
high-risk, autonomy-adjacent change.

## Need

Green unit tests must no longer be accepted as proof that the behavior works.
The self-healing postmortem showed a loop that passed every test while never
observing a single real signal; the same class of failure remains possible for
any high-risk change whose QA plan cites a file that never shipped or whose
"proof" is a fixture written by the test itself.

## Outcome

A high-risk change cannot land unless its QA plan records a real end-to-end
observation (command, observation, timestamp, environment, what it proves), a
falsification of the strongest "this is a no-op" alternative, and only
repo-relative paths that actually exist at land time.

## Acceptance criteria

- A high-risk feature whose QA plan omits `## Live proof` or `## Falsification`
  fails `test:qa-plan` with the missing field named.
- A changed feature doc or QA plan that names a missing repo-relative path fails
  `test:qa-plan` unless it carries `waived-ref: <path> reason: ...`.
- A high-risk feature with a real live proof, falsification, and existing
  referenced paths passes.
- The gate is forward-only: untouched legacy high-risk features are not
  retro-failed.
