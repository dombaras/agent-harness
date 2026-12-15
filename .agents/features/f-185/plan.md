# F-185 — plan

status: planned

## Value-first sequence

1. Wire workers to the real streaming adapter (opencode `--standalone --format json --auto` and agy stream-json parity) while keeping injected execute tests, then write and pass the frozen finish schema file on the agy production path.
2. Put job brief and preflight contracts in the shared Zod library, enforce them at the take and preflight boundaries, and tighten stored job validation additively.
3. Consume the shared placeholder contract from `check-qa-plan` and update its isolated fixtures to copy the artifact-verifier dependencies.
4. Add vendor existence, parity and deterministic rebuild checks to `test:sources` and a non-writing `--check` mode to the vendor builder.

## Owned files

- `templates/scripts/**`
- `scripts/**`
- `tools/build-vendor.mjs`
- `tests/**`

## Read-only files

- `BACKLOG.md`
- `CHANGELOG.md`
- `.agents/qa-plans/F-185.md`

## Product concepts applied

- Trust from evidence, not claims: schemas and deterministic vendor rebuild checks replace implicit assumptions.
- Fail visibly, never silently: missing or drifted vendor bundles and malformed briefs/preflight verdicts fail with named codes.
- One contract, two surfaces: templates and deployed copies stay byte-identical, and build-time gates consume the same artifact contract as the runtime.
