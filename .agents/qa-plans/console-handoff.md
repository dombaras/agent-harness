# QA plan — console handoff (ADR 0002 step 4)

## Coverage map

- services/board/src/lib/console-handoff.ts -> `services/board/src/lib/console-handoff.test.ts` "CONSOLE-HANDOFF: a valid token lands on the agentic loop with an HttpOnly cookie": 303, a relative `Location` (`/console?view=loop`) so the redirect stays on the caller's host, `Set-Cookie` carries `board_token`, `HttpOnly`, `SameSite=lax`, `Cache-Control: no-store`.
- services/board/src/app/console/handoff/route.ts -> thin `GET` wrapper over `consoleHandoff`; the live probe below hits the built route (303 `/console?view=loop` + `Set-Cookie`, unknown token -> `/console?error=unknown-token`).
- services/board/src/lib/console-handoff.test.ts -> self: the five handoff assertions (valid token, whitelisted view, unknown view fallback, unknown token, HTTPS `Secure`).
- `services/board/src/app/console/page.tsx` waived: services/board/src/app/console/page.tsx reason: server-component request plumbing (`?token=` -> handoff redirect, `?view` whitelist pass-through); the redirect target and cookie behavior are asserted in the handoff tests, and the live probe exercises the 303 exchange.
- `services/board/src/components/console/ConsoleShell.tsx` waived: services/board/src/components/console/ConsoleShell.tsx reason: React client state only — `initialView` initializes the existing tab state and defaults to `board`, preserving prior behavior; services/board has no DOM test harness.
- `templates/scripts/board-service.sh` -> manually verified (`bash -n` plus a temp-dir `link` run proving the managed `.env.local` block is idempotent and 0600); the console URL is printed by `console-url` and exercised by the live probe below.
- `docs/adr-operator-console-ownership.md` -> documentation of the handoff contract; no runtime path.

## Parallel-surface & variant audit

- HTTP vs HTTPS: the cookie is `Secure` only when `x-forwarded-proto: https` — asserted in both directions.
- Valid / unknown token: valid 303s with a cookie; unknown returns to the gate with `error=unknown-token` and no cookie — asserted separately.
- Valid / unknown / missing `view`: whitelisted values are passed through, anything else falls back to `loop` — asserted.
- Token in the final URL: asserted absent (`view` only); the raw token travels once in the handoff request and becomes the HttpOnly cookie.
- Host normalization: the handoff emits a relative `Location`, so a `127.0.0.1` request can never redirect through `localhost` and lose the host-only cookie — every redirect in the tests must start with `/`, and the live cookie-jar probe follows it onto the console.
- LibraryOS side: its admin route (LibraryOS `app/api/admin/harness-console/route.ts`) builds the handoff URL; its own test file (LibraryOS `scripts/qa/tests/harness-console-handoff.test.ts`, 4/4 green, now wired into LibraryOS `test:quick`) pins the URL contract, and an anonymous request to the running dev server returns 401.

## Test budget

- wall-clock: ~1 s for `npm test` in `services/board` (unit); the live probe is two `curl` calls against the already-running service.
- teardown: no database or fresh server — the unit test only mutates `BOARD_TOKENS` in-process and restores it; the live probe is read-only.
- tier: T1 (board unit tests) plus a T3 live probe for the built route.

## Oracle & owner

- independent oracle: the HTTP status, `Location`, `Set-Cookie`, `Cache-Control` and `Referrer-Policy` headers — not the function's internal state.
- single owner: `services/board/src/lib/console-handoff.test.ts` for the pure contract; the live probe covers the route wiring.

## Test-design self-check

- [x] T1 real execution path (the built Next route, not only the helper)
- [x] T2 deterministic fixtures (fixed tokens in `BOARD_TOKENS`)
- [x] T3 asserts success and both failure paths (unknown token, unknown view)
- [x] T4 asserts the security-relevant side effect (HttpOnly cookie, `no-store`)
- [x] T5 asserts exact status and redirect target, not "did not throw"
- [x] T6 no sleeps, network or database
- [x] T7 unit test is wired into `services/board` `npm test`; LibraryOS test wired into `test:quick`
- [x] T8 no implementation-internal mocking (only the documented env var)
- [x] T9 covers the HTTPS and HTTP cookie variants
- [x] T10 restores `BOARD_TOKENS`; no shared state
