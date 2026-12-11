# F-136 — tests

status: planned

Intent-level acceptance tests + the minimal tier. Points to
`.agents/qa-plans/F-136.md` (the per-change coverage plan) — never duplicate it.

- Board triage parity (filters/sort/recents/related) follows the existing
  `backlog-view` unit tests.
- Formatting parity (timestamps, durations, elapsed, cost fallback) is pinned by
  `services/board/src/lib/console-format.test.ts`.
- Type-level parity for every panel is enforced by `tsc --noEmit`.
