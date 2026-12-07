# F-124 — tests

status: planned

Intent-level acceptance tests live in `tests/heal.test.js`; the per-change coverage map is `.agents/qa-plans/F-124.md` (not duplicated here).

- Tier: T1 (pure resolver + one CLI integration).
- Add: explicit absent mobile tier resolves the stale device-e2e signal.
- Keep: a generic skipped phase still proves nothing.
- Update: `heal run` closes the item with a "not applicable" outcome.
