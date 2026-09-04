# Superadmin "Development" tab — intent

status: proposed
owned-by: product-manager (intent layer)
owns: the Development tab's board model (Open → In progress → Archive, plus Frozen),
      the P1–P4 priority control, and the take/archive/freeze action set
consumed-by: frontend-engineer (dashboard tab) · system-architect (read/write contract
             with the canonical board)
consumes: `scripts/backlog.js` — the single read/write implementation for `BACKLOG.md`
          (commands: `list`, `add`, `take`, `archive`, `freeze`)

## Actors
- **Super Admin (owner/operator)** — the sole actor served. Web-only operator surface;
  there is NO mobile/member surface here. Needs to view, prioritize, and move open
  development items directly from the dashboard without dropping to the CLI
  (`scripts/backlog.js`) or hand-editing the file, and without relying on an agent to
  run a `take`/`archive`/`freeze` for them. Emotional state: frustrated that the
  canonical board lives in a file only tooling can mutate; delighted when the board is
  a first-class, single-pane part of their operational dashboard.

## Need
A "Development" tab in the superadmin dashboard that reads AND writes the **same**
canonical `BACKLOG.md` at the repo root that the agents use — one source of truth, in
sync with agent tooling, so the operator and the agents never see divergent boards.
Today the operator can only see open work via the CLI or by opening the file; there is
no dashboard surface to view, prioritize, allocate, or archive development items.

## Outcome
The operator can, from the dashboard — with every mutation persisted to the same
file-backed `BACKLOG.md` via `scripts/backlog.js` — (1) see all open / in-progress /
frozen / archived development items, (2) set priority (P1–P4) on Open items, (3)
allocate an item to active work in an opencode session (the `take` action: Open →
In progress, with a handoff path linking the session's `.agents/handoffs/<id>.md`),
and (4) archive (shipped) or freeze items. Measurable: 100% of board mutations are
accomplished in-tab (no CLI/file editing), and the board and dashboard never diverge.

## Acceptance criteria
- The Development tab reads the canonical `BACKLOG.md` at repo root via
  `scripts/backlog.js` (`list`) — never a duplicate or parallel list — so the dashboard
  and agent tooling share one source of truth.
- The tab models the board ladder EXACTLY: **Open → In progress (with handoff/session
  link) → Archive (shipped)**, plus **Frozen**. No finer statuses are introduced.
- Priority is constrained to **P1–P4** and applies to **Open rows only**; setting a
  priority writes through `scripts/backlog.js` and the result stays valid under
  `npm run test:backlog`.
- "Allocate to active work in an opencode session" maps to the `take` action: it moves
  the row Open → In progress and sets a handoff path pointing at the session's
  `.agents/handoffs/<id>.md` (handoff may be `?` if unknown).
- Archive maps to the `archive` action (→ Archive with a closed note); Freeze maps to
  the `freeze` action, which requires a why and a reopen condition (enforced by
  `test:backlog`).
- Every mutation persists to `BACKLOG.md` through `scripts/backlog.js`; any read/write
  failure surfaces as a user-visible error with a retry path — never a silent failure.
- The tab honors all 5 UI states: **ideal** (populated board), **empty** (no rows —
  with a "add first item" CTA), **loading** (skeleton), **error** (read/write failure —
  with retry), **partial** (a single/few rows render without distortion).
- No git auto-commit: mutations persist to the file; committing `BACKLOG.md` remains
  the operator's/agent's job (the tab does not commit or push).

## 5 UI states mapping
| State | Operator view | Way forward (no dead-ends) |
|---|---|---|
| Ideal | Full board: Open (priority-sorted P1→P4) · In progress (handoff link) · Frozen · Archive | Mutate any row in place |
| Empty | "No development items yet" + CTA | "Add first item" → opens an add form (`add`) |
| Loading | Skeleton rows per section | — |
| Error | Inline banner naming the failed read/write + Retry | Retry re-runs the `list`/mutation |
| Partial | Single/few rows render without stretching/blank sections | Same actions available |

## Product concepts applied
- **Single-pane operational health for the owner** — the board joins health, satisfaction,
  and config as one more pane the owner acts from, closing the "blind spot" where the
  canonical work list lives outside the dashboard.
- **Value-led sequencing** — the smallest slice that delivers the core outcome is "view
  + mutate the canonical board in-tab"; finer conveniences (bulk edit, filters) come after.
- **Progressive disclosure** — high-frequency actions (take, set priority, archive) are
  one tap; Frozen/Archive are folded behind sections so the Open board stays the focus.
- **The 5 UI states** — mapped explicitly above; "empty = default" for a fresh board.
- **Mobile-first end-user** — honored by exclusion: this is a web operator feature only;
  no member/mobile surface is touched.

## Out of scope
No schema/DB changes. No mobile surface. No fine-grained statuses beyond the four-section
ladder. No git auto-commit (persist to file only).
