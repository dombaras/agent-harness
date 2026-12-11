# F-136 — Harness-owned operator console

status: proposed

## Actor(s)

The harness operator managing one or more local development projects. They need
to triage board work, check test health, and intervene in the agent loop without
mistaking missing local data for a healthy system.

## Need

“What needs attention, what work is moving, and what can I safely do next?”
Today the useful board, testing, and agent-loop views are scattered across
developer routes embedded in the product app, while the harness service has only
a basic read-only shell. Operators need one harness-owned console for those
daily checks and actions.

## Outcome

From the local `/console`, an operator can work the selected project's board,
understand its test health and agent-loop state, and take only bounded, available
actions. The console is the single harness-owned operator surface; product
members and product administrators continue using the product's own features.

## Acceptance criteria

- An operator can enter a valid local console token and see the project
  associated with it by the local project registry. Missing or unknown tokens
  do not reveal project data.
- The console uses no product sign-in and does not depend on a product database.
- The board shows work by status and lets the operator queue or take work,
  archive or freeze rows, and set priority or epic through clear dialogs.
- An operator can open a row's details, filter the board, and focus the visible
  work without losing the board's status context.
- Board changes give visible success or failure feedback; actions that need
  confirmation make their effect clear before the operator commits.
- Testing health presents a card for each layer, with whether it is running, its
  latest verdict, and available evidence. Missing or partial evidence is marked
  as such, never presented as a passing result.
- Agent-loop status makes its overall verdict and reason, lane status, and last
  results understandable at a glance.
- The operator can pause or resume the orchestrator and use only bounded
  controls that are available for the selected local project. Unavailable
  controls explain why; an attempted action reports success or failure.
- Loading is visibly in progress; empty board or health data is distinguishable
  from an error; failures offer a retry; partial data remains understandable.
- A single row, a single testing layer with data, or one available agent lane
  remains usable and does not imply that missing areas are healthy.

## Boundaries and non-goals

- In scope: the local, token-gated harness console for board work, testing
  health, and agent-loop status and bounded controls.
- The local project registry determines which project's artifacts are shown;
  this console is not a product-facing account or administration surface.
- Product Command Center and Users & Communities remain in LibraryOS.
- Rewriting LibraryOS history is not part of this feature.
- Deleting the embedded developer routes from LibraryOS in a forward commit is
  a separate follow-up, not part of F-136.
- This feature does not add product authentication, product data storage, or
  unrestricted agent/process controls.

## Value case

Operators get one trustworthy place to see and act on development work, testing
health, and agent-loop status. Keeping this work in the harness avoids coupling
developer tooling to product releases and leaves LibraryOS focused on its users.
