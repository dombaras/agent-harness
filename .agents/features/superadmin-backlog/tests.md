# Superadmin "Development" tab — tests

status: planned
owned-by: qa-architect (tests layer)
owns: the progression test asserting the board read/mutation contract runs through the shared `scripts/backlog.js` CLI
consumed-by: qa-runner (executes the QA plan)
consumes: `.agents/features/superadmin-backlog/scope.md` (read/write contract) ·
          `.agents/features/superadmin-backlog/plan.md` (Step 6 — QA progression test)

## Summary

- **Tier**: 3 (API / CLI data logic), run by coverage — the backing `test:api` /
  `test:quick` suites do not reach `scripts/backlog.js` or the new route, so the
  verification is the authored progression test, not a tier label.
- **Coverage map**: `.agents/qa-plans/F-060.md` `## Coverage map` — the single
  source of truth for which changed path maps to which assertion (never duplicated
  here). The four changed code paths are: `scripts/backlog.js` (covered by the
  progression test), `app/api/admin/backlog/route.ts` (covered by the progression
  test + `auth.test.ts`), and `components/superadmin/DevelopmentPanel.tsx` +
  `app/[locale]/page.tsx` (both `waived:` — no React DOM harness in this repo;
  type-checked by `tsc --noEmit` / `next build`, runtime verified manually).
- **Progression test**: `scripts/qa/tests/backlog.test.ts` — shells the real
  `scripts/backlog.js` with `--root <tempdir>` against a temp copy of `BACKLOG.md`
  (non-destructive), asserting `list --json` shape, add / priority re-sort / take /
  archive / freeze, and the error paths.
- **Flow closure**: `flow: backlog-management` lists exactly three surfaces, all in
  the diff; no `variants:` line. No sibling/variant entries beyond the coverage map
  are required (confirmed in `.agents/qa-plans/F-060.md`).

Run (qa-runner): `npx tsx --test scripts/qa/tests/backlog.test.ts`, then
`npm run test:qa-plan`.

## Reference waivers (F-135 import)

These paths are product-relative in the original LibraryOS checkout (ADR 0002 import).
They are intentionally absent in agent-harness; the live equivalents live under `services/board/`.

waived-ref: .agents/qa-plans/F-060.md reason: imported from LibraryOS by F-135 (ADR 0002); product-relative path intentionally absent in agent-harness
waived-ref: app/api/admin/backlog/route.ts reason: imported from LibraryOS by F-135 (ADR 0002); product-relative path intentionally absent in agent-harness
waived-ref: auth.test.ts reason: imported from LibraryOS by F-135 (ADR 0002); product-relative path intentionally absent in agent-harness
waived-ref: components/superadmin/DevelopmentPanel.tsx reason: imported from LibraryOS by F-135 (ADR 0002); product-relative path intentionally absent in agent-harness
waived-ref: app/[locale]/page.tsx reason: imported from LibraryOS by F-135 (ADR 0002); product-relative path intentionally absent in agent-harness
waived-ref: scripts/qa/tests/backlog.test.ts reason: imported from LibraryOS by F-135 (ADR 0002); product-relative path intentionally absent in agent-harness
