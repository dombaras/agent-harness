# F-118 — diagnosis

status: confirmed
symptom: resolved-heal-item-board-row-open
confidence: high
falsifier: orchestrator (inline bounded review; falsifier persona not dispatched in this run)

## Observed vs expected

- Observed: `heal-nightly-00a0dd82` (`static-unit`) closed at `2026-12-06T18:14:39Z` with `outcome.kind=resolved`, yet board row **F-114** (`[heal:nightly:00a0dd82] …`) is still in `Open`.
- Expected: a resolved item owns no open board row — the store item and its tracking row move together. A recurrence reopens the same row (existing `buildBoardAction`). The row is the durable summary; leaving it open makes the board disagree with `heal status`.

## Evidence

| Observation | Evidence | Source pointer |
|---|---|---|
| Item closed by a green nightly phase | ledger event `state:"closed"`, `outcome.reason:"static-unit passed at 2026-12-06T18:14:39.412Z"` | `.agents/qa-runs/heal/ledger.jsonl:1285` |
| No open store item for the signature | state has only `heal-nightly-456109be` (device-e2e) | `.agents/qa-runs/heal/state.json` |
| Board row still open | `F-114 … [heal:nightly:00a0dd82] …` | `BACKLOG.md` `## Open` |
| `resolveItems()` closes the store item only | no board writer is called from the resolve path | `templates/scripts/heal.js:581-601` |
| `applyBoard()` handles only newly recorded items | `watchOnce` passes `recorded`, never `resolved` | `templates/scripts/heal.js:610-623` |

## Candidate causes

| # | Cause | Likelihood | Discriminating test | Result |
|---|---|---|---|---|
| 1 | `resolveItems()` closes the store item but never archives the tracked board row, so the row survives resolution | high | seed row + green rerun: store item `closed`, row still `open` | confirmed |
| 2 | A later failure re-filed/reopened the row after the resolution | low | ledger order: no event for the signature after the `closed` event; store has no classified item | ruled out |
| 3 | The row belongs to a different signature (marker mismatch) | low | row task contains `[heal:nightly:00a0dd82]`, identical to `boardMarker(item)` | ruled out |

## Ruled out

| Cause | Why ruled out | Evidence |
|---|---|---|
| Later recurrence | No ledger event after the close; store has no open item for `00a0dd82` | `.agents/qa-runs/heal/ledger.jsonl:1285` (last event for signature) |
| Marker mismatch | Exact `[heal:nightly:00a0dd82]` marker present in F-114 | `BACKLOG.md` open row |

## Falsification

- Reviewer: orchestrator (inline bounded review)
- Strongest alternative: the row is intentionally left open for human follow-up after an auto-resolution.
- Test that separates it: the same code path archives nothing and no contract/doctext says a resolved heal row stays open; the postmortem requires resolved items to be closed, never deleted, and status/board to agree.
- Outcome: alternative rejected; archiving with a `resolved: … passed at …` note preserves the audit trail while closing the row.

## Outcome oracle

- Before (red): temp repo with a failing gate → `heal run` files a row; green gate rerun → `heal run` closes the store item but the row remains in `Open`.
- After (green): identical sequence → store item `closed` **and** the row is archived with a `resolved: <test> passed at <ts>` note; a recurrence reopens the same row.
- Command / observation: `node --test tests/heal.test.js` and the `heal-loop-e2e` gate E2E (`board_resolved` + `BACKLOG.md` open/archive marker counts).
