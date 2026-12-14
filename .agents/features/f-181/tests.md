# F-181 — tests

status: planned

Intent-level acceptance tests + the minimal tier. Points to
`.agents/qa-plans/F-181.md` (the per-change coverage plan) — never duplicate it.

- Unit: vendored zod/picomatch contract, artifact verifier placeholder/skeleton rejection, deriveOwned, designSteps matrix, T3 floor elevation, outcome router and no-progress exit.
- Integration: temp git repos with fake runtime binaries covering take rejection, preflight sync/lease/conflict, F-398 replay, valid artifact + malformed JSON, repair loops, policy violation revert, needs_input + retry --answer.
- Factory E2E: queued T1 auto-intake through spec → implement → verify → land; T3 floor park; crash reclamation; stall watchdog; daemon lease/resume; vendored bundle in zero-node_modules repo.
