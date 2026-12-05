# F-112 — doctor drift is stale-manifest false drift

## Actor(s)/Who

- The solo operator (or the autonomous loop) who trusts `agent-harness doctor`
  and the self-healing loop's drift source to decide whether a checkout is
  healthy.

## Need/Why

Two false signals kept the loop from trusting doctor: a checkout whose deployed
scripts already match the current templates still reported permanent "harness
drift", and the nightly freshness check failed with "invalid timestamp" even
though the report carried a fresh ISO `finishedAt`. The first could never heal
because `update` called itself a no-op and never repaired `.harness.json`.

## Outcome

A harness source repo whose deployed bytes equal the templates reports zero
drift; the next `update` repairs a stale `.harness.json` manifest (and commits
only that file) instead of printing "Nothing-to-Update"; and doctor reads the
first *parseable* nightly timestamp so an unparseable run-id `stamp` cannot
shadow a valid `finishedAt`.

## Acceptance criteria (list)

- Given deployed harness files whose bytes equal the templates but whose
  `.harness.json` hashes are stale, `update` sets `nothingToUpdate=false`,
  rewrites `.harness.json`, and commits exactly that file.
- Given only a project-owned manifest key (package.json, `.gitattributes`,
  `.ignore`, `opencode.json`, `BACKLOG.md`, `.agents/{heal,nightly,feedback}.json`)
  is stale, `update` remains a true no-op and leaves the file untouched.
- Given `nightly/latest.json` with an unparseable `stamp` and a fresh ISO
  `finishedAt`, doctor reports `[ok] last nightly` and never "invalid timestamp".
- Given the doctor fix, the field order still matches
  `templates/scripts/qa/doctor-artifact.js` (finishedAt, startedAt, generated_at,
  at, stamp).
- Existing no-op and nightly-artifact assertions are not weakened or skipped.

## Boundaries

- In scope: the `update` no-op predicate and the doctor nightly timestamp
  candidate order in `bin/agent-harness.js`.
- Out of scope: the manifest hash algorithm, doctor drift's skip list, heal
  policy semantics, and the `update` staging/commit policy beyond the
  manifest-only repair.
