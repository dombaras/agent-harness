# Superadmin "Development" tab — scope (read/write contract)

status: proposed
owned-by: system-architect (scope layer)
owns: the JSON read contract + the `priority` mutation on `scripts/backlog.js`
consumed-by: frontend-engineer (superadmin API + dashboard tab)
consumes: `.agents/features/superadmin-backlog/intent.md` (product source) ·
          `scripts/backlog.js` (single read/write implementation) ·
          `scripts/qa/check-backlog.js` (validity gate)

This document fixes the **contract** between the new superadmin API and the
canonical board (`BACKLOG.md`). It is the single source of truth for what the
API reads and writes; the API never re-derives the board from the raw file.

## 1. Read contract — `list --json`

`node scripts/backlog.js list --json` prints **one** JSON object to stdout (no
human text) and exits 0. This is the exact shape the API consumes:

```json
{
  "active":     ["<string bullets from the 'Active / next' section, or []>"],
  "inprogress": [ { "id": "F-060", "task": "...", "handoff": "..." } ],
  "open":       [ { "id": "F-055", "priority": "P2", "task": "...", "evidence": "..." } ],
  "frozen":     [ { "id": "F-002", "task": "...", "condition": "..." } ],
  "archive":    [ { "id": "F-004", "task": "...", "closed": "..." } ]
}
```

Column mapping from the markdown cells:

| JSON key      | cell columns (source header)      | field mapping                                    |
|---------------|-----------------------------------|--------------------------------------------------|
| `active`      | `## Active / next` bullets        | bullet text (marker + emphasis stripped)         |
| `inprogress`  | [ID, Task, Handoff]               | `id` `task` `handoff`                            |
| `open`        | [ID, P, Task, Evidence]           | `id` `priority` `task` `evidence`                |
| `frozen`      | [ID, Task, Why frozen / reopen]   | `id` `task` `condition`                          |
| `archive`     | [ID, Task, Closed]                | `id` `task` `closed`                             |

- `open` rows are returned **priority-sorted P1 → P4** (stable sort, so
  equal-priority rows keep file order).
- All fields are strings; empty cells render as `""`.
- Parsing reuses the existing `getRows`/`dataRows` helpers — the JSON path and
  the human `list` path share one parser; there is no duplicate table logic.

## 2. Action set and CLI argv mapping

The API exposes five mutations; each maps 1:1 onto an existing-or-new
`scripts/backlog.js` command and is executed by **shelling out** to the script
(never by editing `BACKLOG.md` directly):

| API action | CLI argv (single write path)                                      |
|------------|-------------------------------------------------------------------|
| add        | `add <task> [--p P1..P4] [--evidence x] [--id F-xxx]`             |
| take       | `take <id> [--handoff path]` (Open → In progress)                 |
| archive    | `archive <id> [--closed note]` (→ Archive)                        |
| freeze     | `freeze <id> [--why x] [--reopen x]` (→ Frozen)                   |
| priority   | `priority <id> --p P1..P4` (re-prioritize an **Open** row)        |

`priority` is the only new command: it changes the priority cell of an Open row,
re-inserts it in priority order (reusing `insertOpen`), and writes the file. It
is also exported as `cmdPriority(state, argv)` so it is unit-testable
in-memory without touching disk.

## 3. Invariants (must all hold after any write)

1. **Priority is Open-only.** In progress / Frozen / Archive rows carry no
   priority. `priority` on a non-Open id exits 1 with a message to stderr.
2. **Priority is the P1–P4 enum.** Any other value is rejected (exit 1).
3. **Open stays sorted P1 → P4.** Enforced by `insertOpen` on `add` and by the
   re-insert on `priority`.
4. **`test:backlog` stays green.** Every write preserves non-empty priority +
   evidence cells on Open rows, non-empty handoff on In-progress rows, non-empty
   "why/reopen" on Frozen rows, and unique IDs (see `scripts/qa/check-backlog.js`).
5. **One write path.** The API mutates the board only by shelling out to
   `scripts/backlog.js`. There is no second writer, no ORM, no DB mirror — the
   API is a thin argv wrapper, exactly like `.opencode/tools/backlog.ts`.

## 4. Concurrency note

`BACKLOG.md` is the source of truth and the script reads-then-writes it in one
process. There is **no locking**; concurrent writes are **last-write-wins**. The
API is a single operator surface, so contention is expected to be rare; if it
ever materializes, the fix is to serialize mutations at the API layer (queue
per session), not to add file locks to this script.

## Out of scope

No API route, no React UI, no schema/DB changes, no git auto-commit (the file
is persisted; committing remains the operator's/agent's job — see intent.md).
## Reference waivers (F-135 import)

These paths are product-relative in the original LibraryOS checkout (ADR 0002 import).
They are intentionally absent in agent-harness; the live equivalents live under `services/board/`.

waived-ref: .opencode/tools/backlog.ts reason: imported from LibraryOS by F-135 (ADR 0002); product-relative path intentionally absent in agent-harness
