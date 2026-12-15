# F-185 — intent

status: proposed

## Actor(s)

Operators and maintainers of the parallel feature orchestrator and the people who rely on its build-time gates in target repositories.

## Need

F-181 shipped the orchestrator robustness loop, but five plan-v4 contracts were left partially wired: workers still used the legacy non-streaming argv instead of the real streaming adapter, the finish-payload JSON schema was never written to a file for runtimes that accept `--json-schema`, job briefs and preflight verdicts had no shared Zod schemas and stored jobs were validated too loosely, `check-qa-plan` kept its own placeholder rules instead of the shared artifact verifier, and `test:sources` did not guard the vendored bundles against disappearance, template/deployed drift or non-deterministic rebuilds.

## Outcome

The orchestrator worker runs through the streaming adapter with the real `opencode --standalone --format json --auto` argv, both agy and the journal validate their structured contracts with the single vendored Zod source, `check-qa-plan` consumes the shared placeholder contract, and `test:sources` fails when vendor bundles are missing, out of parity or not reproducible.

## Acceptance criteria

- Worker planning and execution use the streaming adapter argv and parser while preserving the injected-execute test path.
- The frozen Draft 2020-12 finish schema is written to disk and passed as `--json-schema` on the agy production path.
- `JobBriefSchema` and `PreflightSchema` exist in the shared runtime library, are enforced at the take/preflight boundaries, and stored jobs are validated with a tighter additive schema.
- `check-qa-plan` uses the shared artifact placeholder contract, with its isolated test fixtures copying the required dependency files.
- `test:sources` checks vendor existence, template/deployed parity and deterministic rebuilds, and `tools/build-vendor.mjs --check` fails on drift without writing files.

## Boundaries

- In scope: the five F-181 plan-v4 gap closures across templates/scripts, deployed scripts/, tools/build-vendor.mjs, tests, feature docs and the changelog.
- Out of scope: new orchestrator features, store migrations, or changing the pinned repair-invocation contract used by heal.
