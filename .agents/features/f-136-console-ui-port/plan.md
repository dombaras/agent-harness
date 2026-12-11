# F-136 — plan

status: planned

## Value-first sequence

1. Operator can see the board: port the board panel and its dialogs over
   `/api/board` + `/api/items` (the smallest useful slice).
2. Operator can see what is running: port the testing-health layer cards over
   `/api/console/testing-health`.
3. Operator can see and steer the loop: port the agent-loop panel and factory
   view over `/api/console/agent-loop[/actions]`.
4. One entry point: a token-gated `/console` page with Board / Testing / Agent
   loop tabs, so the operator no longer needs the product screens.

## Product concepts applied

- Value-first: the board (the operator's daily surface) lands before the
  diagnostic panels.
- Truthful state: every panel keeps the imported five-state behavior (loading,
  error + retry, empty, partial, limitation) instead of hiding unavailable
  local telemetry.
- Plain language: station/lane labels say what is running or blocked; the raw
  state is secondary.
