# F-112 — diagnosis

status: confirmed
symptom: doctor-permanent-manifest-drift + nightly-invalid-timestamp
confidence: high
owner: orchestrator
falsifier: self-review (read-only; bounded context — no separate persona run)

## Observed vs expected

- Observed: `agent-harness doctor --target .` warned `3 drifted file(s):
  scripts/finalize.js, scripts/heal.js, scripts/qa/heal-init.js` although `cmp`
  showed the deployed bytes were byte-identical to `templates/`. The same run
  failed `last nightly` as `stale (invalid timestamp)` while
  `.agents/qa-runs/nightly/latest.json` carried a fresh ISO `finishedAt`.
- Expected: identical bytes plus a stale manifest repair on the next `update`,
  and a freshness verdict derived from a parseable timestamp.
- Reported by / evidence pointer: F-112 board row; checkpoint in
  `.agents/handoffs/F-112.md`.

## Evidence

| # | Evidence | Source (file:line / command / log) | Supports |
|---|---|---|---|
| 1 | deployed scripts are byte-identical to templates | `cmp` on the three files | the drift is in the manifest, not the bytes |
| 2 | `.harness.json` still recorded 0.9.0-era hashes | `.harness.json` `updatedAt: 2026-12-05T18:24:38Z` | F-109/F-110/F-111 changed files after the last real deploy |
| 3 | `nothingToUpdate` ignored manifest staleness | `bin/agent-harness.js:1644` (pre-fix) | a manifest-only repair was classified as a no-op and never written |
| 4 | doctor walks the recorded manifest keys | `templates/scripts/qa/doctor-artifact.js:75-113` | stale hashes become permanent false drift |
| 5 | nightly timestamp used first truthy field | `bin/agent-harness.js:2688` (pre-fix) | truthy-but-unparseable `stamp` shadowed `finishedAt` |
| 6 | artifact already used first parseable | `templates/scripts/qa/doctor-artifact.js:218-230` | the CLI copy had drifted from the shipped contract |

## Candidate causes

| # | Cause | Likelihood | Discriminating test | Result |
|---|---|---|---|---|
| 1 | deployed files really differ from templates | high | `cmp` on all three files -> exit 0 | refuted |
| 2 | `update`'s no-op predicate ignores the manifest | high | corrupt a recorded hash while bytes match; pre-fix update still reports no-op | confirmed |
| 3 | doctor drift compares against the working tree instead of the manifest | low | `computeManifestDrift` reads `.harness.json` `files` | refuted |
| 4 | `stamp` is the only timestamp present | medium | the report has a fresh ISO `finishedAt` | refuted |
| 5 | `Date.parse` rejects `YYYY-MM-DDTHHMM` | high | `Date.parse("2026-12-05T1734")` -> NaN | same defect class as #2; separates the timestamp fix |

## Ruled out

| Cause | Why ruled out | Evidence |
|---|---|---|
| real byte drift | all three deployed files are byte-identical to templates | `cmp` |
| doctor reads the wrong root | the same run names the correct three deployed paths | doctor output |
| missing nightly artifact | `latest.json` existed and parsed | fixture + field inspection |
| test flake | both failures reproduce deterministically in hermetic fixtures | new tests |

## Falsification

- Reviewer: self-review (read-only; bounded context)
- Strongest alternative: the three scripts were never re-deployed, so the fix
  should ship them again rather than repair the manifest.
- Test that separates it: after the first fix, corrupting only a recorded hash
  (bytes untouched) turns a no-op into a manifest-only commit, proving the
  repair path; a byte-diff path would rewrite the script itself.
- Outcome: alternative refuted; manifest staleness is the discriminator.
- Residual uncertainty: project-owned keys must be excluded or every project
  edit would cause manifest churn; covered by a dedicated no-op test.

## Outcome oracle

- Before (red): stale hash + matching bytes -> `nothingToUpdate === true` and
  `.harness.json` never repaired; `stamp`-only ordering -> "invalid timestamp".
- After (green): the new tests in `tests/agent-harness.test.js` pass:
  stale drift-tracked key -> `nothingToUpdate === false`, one manifest-only
  commit, repaired hash; project-owned key -> still a no-op; unparseable `stamp`
  + fresh `finishedAt` -> `[ok] last nightly`.
- Command / observation: `node --test --test-name-pattern "F-112"
  tests/agent-harness.test.js` -> 3/3.
- Environment / surface: hermetic temp-git fixtures; `bin/agent-harness.js`
  (CLI source; templates unaffected by design).
- Independent owner: orchestrator planned and executed the assertions.
