# F-169 — tests

Canonical QA plan lives at `.agents/qa-plans/F-169.md`.

Summary:
- Unit progression & regression tests in `services/board/src/lib/agent-loop.test.ts` (F-169 block).
- Compile & bundle verification: `npm run lint` (`tsc --noEmit`) and `npm run build` (`next build`) in `services/board/`.
- Script syntax & dry-run check for `scripts/board-service.sh rebuild`.
- Live verification against `http://127.0.0.1:3021/console?view=loop` (HTTP 200 on all chunks, `/api/console/agent-loop` JSON, headless Edge screenshot).
