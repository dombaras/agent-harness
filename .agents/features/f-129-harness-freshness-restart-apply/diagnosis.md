# F-129 — diagnosis

status: confirmed
symptom: update available stays pending across a service+TUI restart; sweep can paint current over a live pre-deploy process
confidence: high
owner: orchestrator
falsifier: orchestrated-in-place

## Observed vs expected

- Observed: LibraryOS stayed on `⚠update pending` after the user restarted `opencode service` and the TUI, while a manual `agent-harness update` from the same 0.9.15 checkout succeeded with no hand-edit/accepted-drift warnings.
- Expected: a restart either applies the behind checkout through the sanctioned path or shows `↻restart`, never an endlessly pending badge that no restart can resolve.
- Reported by / evidence pointer: handoff `harness-update-0.9.15-libraryos.md`; report session `ses_da856d147ffeXil3ey14P1faPP` at 2026-12-08 21:57Z.

## Evidence

| # | Evidence | Source (file:line / command / log) | Supports |
|---|---|---|---|
| 1 | The report session and the whole 21:57Z window are in the harness repo; `session_v2` shows no LibraryOS session between 18:58Z and the next day | `node /tmp/opencode/dbq.js "select … from session_v2 where directory like '%publicvirtuallibrary%'"` | no session activity ever reached the apply path |
| 2 | `sweepKnownTrees()` only writes `blocked / update available`; applying lives solely in `evaluate()` on session activity | `contrib/global-plugins/harness-freshness.ts` (sweep comment + `evaluate`) | restart re-paints pending without applying |
| 3 | Service pid 3127403 started 21:54:44Z; 0.9.15 deploy wrote `.harness.json` 21:59:30Z and `AGENTS.md`/`opencode.json` 21:59:30Z; the 05:52Z sweep still wrote `current` | `/proc/3127403/stat`, file mtimes, `.serve/harness-freshness.json` | the sweep hid a still-required restart |
| 4 | Manual CLI deploy: `0 created, 4 overwritten, 0 backed up, 0 adopted, 36 preserved`, commit `0e5f581`, pushed; target now reads 0.9.15 | target `git log`, `.harness.json` | the previous failure class (stale checkout / hand edits) is fixed |

## Candidate causes

| # | Cause | Likelihood | Discriminating test | Result |
|---|---|---|---|---|
| 1 | No apply trigger exists when a project is inactive: the sweep never applies and the user sent no message in LibraryOS after the restart | high | Query the store for LibraryOS activity in the 21:54–21:59Z window; inspect the report session's directory | confirmed |
| 2 | Auto-apply ran but failed and its verdict was overwritten by a later sweep | medium | Search verdict/transcript/log for `update failed` or a partial harness commit before `0e5f581` | ruled out |
| 3 | Same class as the 0.9.5→0.9.11 failure: a hand-edited harness file blocks the deploy | medium | Manual CLI deploy and dry-run hand-edit/adopt counts | ruled out |

## Ruled out

| Cause | Why ruled out | Evidence |
|---|---|---|
| Auto-apply failed and was overwritten | No `update failed` verdict, no partial commit, no `.harness-backup/`; the only deploy is the manual `0e5f581` | target `git log`, `.serve/harness-freshness.json` history |
| Hand-edit gate / diverged checkout (previous failure) | Manual deploy reported 0 backed up, 0 adopted and succeeded without `--accept-harness` | deploy output in the handoff, target `.harness.json` |

## Falsification

- Reviewer: orchestrator (falsifier persona not dispatched; evidence is a live process/deploy time comparison)
- Strongest alternative: the user's TUI did send activity in LibraryOS and the event lost its location (candidate A of the handoff).
- Test that separates it: store query over the exact window — no LibraryOS session/message exists at all, so no event could carry a location.
- Outcome: the no-trigger cause survives; the location-loss cause cannot explain the observed window.
- Residual uncertainty: a future restored-session event that lacks a location could still skip; setup-scoped apply covers the no-event case, not a malformed event in a different project.

## Outcome oracle

- Before (red): the new startup-apply test fails (setup leaves `.harness.json` at 9.0.0 and no verdict/`active`).
- After (green): `node --test tests/harness-update.test.js` → 23/23, including the setup-scoped apply and the sweep activation test.
- Command / observation: `node --test tests/harness-update.test.js`
- Environment / surface: Node 24, type-stripped real plugin, temp git fixture.
- Independent owner: orchestrator.

## Open questions

- After a service restart, confirm the per-location setup applies a behind checkout on the real LibraryOS tree (activation is pending a restart).
