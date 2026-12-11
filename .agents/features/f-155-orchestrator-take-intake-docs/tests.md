# F-155 — tests

status: planned

Intent-level acceptance tests + the minimal tier. The per-change coverage plan is
`.agents/qa-plans/F-155.md` — never duplicate it.

- Take succeeds on a tracked `.agents/` tree while its own scaffold docs are
  untracked: `tests/orchestrator-lifecycle.test.js` "take ignores its own intake
  docs in a tracked worktree and claims only after validation".
- Unrelated dirt still blocks: the same test asserts exit 2 and
  `working tree is not clean (1 path(s))` before the retry.
- The board is not claimed on refusal: the fake board CLI appends to
  `.claim.log`; the test asserts it does not exist after the refusal and contains
  `F-1` after the successful retry.
- The deployed copy cannot drift: a byte-identical test compares
  `scripts/orchestrator.js` with `templates/scripts/orchestrator.js`.
- Tier: T1, `npm run test:orchestrator`.
