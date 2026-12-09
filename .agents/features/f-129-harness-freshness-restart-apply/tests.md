# F-129 — tests

status: shipped

Intent-level acceptance: a behind checkout is applied at per-location setup with no session message and yields `restart-needed` naming the loaded build; the registry sweep still never applies; a current-version sweep over a pre-deploy process yields `restart-needed`, not `current`.

Minimal tier: T1 (`node --test tests/harness-update.test.js`). Coverage detail lives in `.agents/qa-plans/F-129.md`.
