# F-185 — tests

status: planned

Intent-level acceptance tests + the minimal tier. Points to
`.agents/qa-plans/F-185.md` (the per-change coverage plan) — never duplicate it.

- Unit: runtime schemas validate/reject briefs and preflight verdicts; stored job schema rejects malformed job values while accepting additive/legacy fields; worker plan and label use the streaming adapter argv and agy `--json-schema`.
- Integration: worker runWorker production schema write and injected-execute path; `check-qa-plan` fixtures keep placeholder behavior with shared artifact verification; `tools/build-vendor.mjs --check` and `test:sources` vendor parity/rebuild verification.
- Gates: `test:sources`, `test:quick`, `test:orchestrator`, `lint`, `test:qa-plan`, `test:product`, `test:wiring`.
