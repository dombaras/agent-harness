# F-080 — self-healing loop closure: gap analysis

status: analysis complete · implementation not started
date: 2026-11-28
scope: make the shipped self-healing loop observe real signals instead of fixtures

## Verdict

The control plane is built and tested; the data plane was never delivered. The
loop is active every 5 minutes and has produced exactly zero observations since
it was enabled. It is not "healthy" — it is blind. `heal status` says
`healthy: true` because `open == 0`; `heal report` says `unobserved` because
there are zero KPI samples. The operator sees the first message, not the second.

## How the loop is supposed to work

```
producer artifact  ->  watch reader  ->  normalize/dedupe  ->  classify T0-T3
                   ->  one playbook or escalate  ->  one board row per signature
                   ->  (observe/assist/auto only where policy allows)

producer KPI facts ->  heal run  ->  KPI ledger  ->  heal report (baseline, HHI)
```

The reader half exists. The producer half and the scheduler half are missing.

## Evidence snapshot (2026-11-28)

- `agent-heal.timer` is active, 5-minute cadence; last run 06:53:53 IST, exit 0.
- `agent-heal.service` runs
  `templates/scripts/heal.js watch --once --root /home/ronen/develop/agent-harness`.
- 141-line watch log: every pass says `0 signal(s), 0 new` (00:35–06:53).
- `.agents/qa-runs/` contains only `heal/watch.out.log` and `watch.err.log`.
  Missing: `nightly/latest.json`, `gates/ledger.jsonl`, `doctor/latest.json`,
  `feedback/ledger.jsonl`.
- `heal report` and `heal run --dry-run` both report `sample_count: 0` /
  `samples_seen: 0`.
- LibraryOS (`.harness.json` 0.6.5) has the heal files and a valid policy, but
  no heal timer; the only heal timer points at the agent-harness checkout.
- No `agent-nightly-*` timer exists, so `nightly.js run` has never run.

## Gap inventory

| # | Gap | Evidence | Effect | Severity |
|---|-----|----------|--------|----------|
| G1 | Gate ledger has no writer | `scripts/qa/run-gates.js` contains no `qa-runs`/ledger write; only `heal.js` reads it | gate signals can never fire | P0 |
| G2 | Doctor artifact has no writer | repo-wide search: only the heal reader references `qa-runs/doctor/latest.json` | doctor/drift signals can never fire | P0 |
| G3 | Nightly producer never runs | `scripts/nightly.js` writes `nightly/latest.json`, but no `agent-nightly-*` timer and no report | nightly signals can never fire; no nightly baseline | P0 |
| G4 | The timer runs `watch`, not `run` | unit file `ExecStart ... watch --once` | KPI ledger empty; `report` permanently `unobserved`; no trend/HHI | P0 |
| G5 | Declared sources are unimplemented | policy has `ci, nightly, uat, gate, doctor, drift, session`; `readSourceSignals` handles only nightly/gate/doctor (drift via doctor) | `ci`, `uat`, `session` silently do nothing; config lies | P0 |
| G6 | No install path for the heal timer | `agent-heal.service` is a hand-written `static` unit; LibraryOS has none; plan promised `agent-harness heal init` seeds a timer | adoption is manual and dark by default | P0 |
| G7 | "Healthy" is vacuous | `status` returns `healthy: true` when `open == 0`, even with zero observations; no stale/unobserved field | false confidence; `orient` repeats it | P0 |
| G8 | Tests exercise the parser, not the producers | `tests/heal.test.js` creates `qa-runs/{nightly,gates,doctor}` fixtures itself and spawns the CLI; no test invokes the real producers or a timer | green suite cannot detect G1–G6 | P0 |
| G9 | QA plan missing | `tests.md` and `plan.md` reference `.agents/qa-plans/F-076.md`; it never existed in git history | required coverage map/waivers absent | P1 |
| G10 | Deployment E2E absent | `tests.md` promised `tests/heal-deploy.test.js`; not present | no proof init/update + timer works in a target repo | P1 |
| G11 | Watch ignores feedback | `readSourceSignals` does not read `feedback/ledger.jsonl`; only `run` ingests it | two loops with overlapping ownership | P1 |
| G12 | Docs overstate behavior | `docs/self-healing.md` says watch reads "the configured sources" without naming the implemented subset or prerequisites | operator cannot tell what is live | P1 |
| G13 | No freshness/source health surface | no command shows per-source: producer exists? last artifact? last signal? | blind spots stay invisible | P1 |
| G14 | No multi-repo scheduling | one timer, one root; LibraryOS deployed but dark | "deployed" ≠ "observing" | P2 |
| G15 | Session/transcript signals undefined | `session` accepted in policy, no reader, no privacy contract | promised source is a no-op | P2 |

## Why the tests are green

The suites are real but test the wrong seam:

- `tests/heal.test.js` writes `nightly/latest.json`, `gates/ledger.jsonl`, and
  `doctor/latest.json` in a temp root, then asserts `watch`/`status`/`report`
  behavior. That proves the parser and decision core work; it does not prove
  any producer writes those files.
- `tests/heal-repair.test.js` exercises the bounded action executor in a temp
  git repo. Again a component, not the deployed loop.
- Nothing asserts "run the real gate battery, then observe a new ledger line",
  "install the timer, then observe an artifact after the interval", or "a real
  nightly failure becomes one board row".
- `finalize` gates check conventions (tests, changelog, board, docs links), not
  runtime behavior in the target environment. A fixture can satisfy every gate.

## Closure plan (value-first)

### Phase A — truth before more mechanism (P0, small)

1. `heal status` gains `observed`, `stale_sources[]`, and `last_observation_at`;
   `healthy` requires at least one fresh observation. `orient` shows
   `unobserved` / `stale` instead of `healthy`.
2. `heal sources` lists every policy source with: reader implemented? producer
   implemented? last artifact timestamp? last signal timestamp?
3. Policy validation refuses a declared source with no registered reader, or
   warns loudly with `--allow-planned-sources` for explicitly planned ones.
4. Tests: missing/malformed artifacts → `unobserved`, never `healthy`; stale
   window crossing → `stale`; every policy source either registered or marked
   `planned` with a reason.

Exit: a fresh repo cannot report "healthy" without a fresh fact.

### Phase B — one real signal end-to-end (P0)

Pick the gate path because it is deterministic and local:

1. `scripts/qa/run-gates.js` appends one event per phase to
   `.agents/qa-runs/gates/ledger.jsonl` in the main checkout:
   `{schema, at, phase, result, error?, log?, environment, sha}`. Append-only,
   one line per run, no rewrites.
2. The heal timer runs `heal run` (ingest) and `heal watch --once` in one
   service, or two ordered oneshots with a lock.
3. Test: in a temp repo, invoke the real `run-gates.js` with one failing and one
   passing fake gate; then invoke the real `heal.js watch`; assert exactly one
   item and one board action for the failing phase; a second watch pass does not
   duplicate; a green rerun prevents replay.
4. Test: `heal report` has `sample_count >= 1` after the same run.

Exit: a real red gate produces exactly one routed item within one poll, proven
without hand-written fixture artifacts.

### Phase C — nightly and doctor producers (P1)

1. `agent-harness install-nightly` (or `heal init`) installs and enables
   `agent-nightly-<slug>.timer`; `doctor` fails when heal is enabled and the
   timer is absent or its last run is older than 2 intervals.
2. Add a doctor artifact writer: `agent-harness doctor --json` output persisted
   to `.agents/qa-runs/doctor/latest.json` by the scheduled check, including
   `ok`, `drift`, `version`, `at`, and the report pointer. Drift > 0 must reach
   `doctorSignals` as T0.
3. Tests: temp repo → install timer files (no systemd needed; assert unit
   contents + ExecStart) → run the producer → artifact exists with schema →
   watch sees the failure. E2E test for `heal-deploy`.

Exit: nightly and drift can wake the loop; a target repo install is verified.

### Phase D — source truth (P1)

For each of `ci`, `uat`, `session`:

- implement a reader + producer contract, or
- remove it from the default policy and docs and list it under `planned_sources`
  with the phase that will add it.

Add `test:sources`: for every source in the shipped default policy, assert a
reader function exists, a producer is named, and a contract fixture is present.
A default policy must never silently promise an unimplemented source.

Exit: policy and behavior are identical by test.

### Phase E — per-repo deployment (P2)

1. `heal init` installs policy + timer per repo (systemd user unit, oneshot,
   `OnUnitActiveSec=5min`, `RandomizedDelaySec`, no restart storm) and prints
   the verification command.
2. LibraryOS gets its own timer and ledger; the agent-harness timer stays
   scoped to agent-harness.
3. `heal status --json` is repo-local; a fleet report can aggregate later
   (F-079 Phase 5), not now.

Exit: two repos show independent, fresh observations.

### Phase F — session/transcript-derived signals (P2/P3)

Do not read raw transcripts. Define privacy-preserving derived signals from the
existing `agent-report` / provider-stats join (tool-error rate, retry rate,
escalation rate, cost per feature, context resets) and route only threshold
breaches. A raw-transcript reader needs its own privacy/redaction review and is
out of scope for this feature.

## Definition of done

A reviewer can run this sequence on a clean checkout and see it pass:

1. `heal status` before any producer run: `observed: false`, not `healthy`.
2. Make one gate fail; within one heal interval: exactly one item, one board row
   with the stable `[heal:gate:<sig8>]` marker, and `heal status` shows it open.
3. Repeat the same failure: `last_seen` updates, no second row.
4. Fix the gate and rerun: the old failure is not replayed.
5. `heal report`: at least one gate sample and a non-null top driver once two
   samples exist.
6. Stop the producer: `heal status` reports the source stale after the window.
7. `heal pause`; make another failure; no new item is created.
8. Install on a second repo (LibraryOS): its own timer fires, its status is
   fresh, and it does not write into agent-harness.

## Test design

- Producer contract tests (real scripts, temp root, real output files).
- Reader integration tests (producer output → watch → normalized item), not
  hand-written JSON fixtures.
- Scheduler/install tests (unit file content, ExecStart, timer interval,
  idempotent reinstall, doctor stale check).
- Negative tests (missing, malformed, stale, future-dated artifact; kill switch;
  duplicate poll; crash mid-poll).
- One E2E per source; no source is "covered" by a fixture alone.

## Out of scope

- Expanding repair tiers or auto-merge (F-079 Phases 3–5).
- Fleet telemetry/governance.
- Raw transcript ingestion.

## Evidence

- `templates/scripts/heal.js:317-334` — only 3 readers.
- `templates/scripts/qa/heal-lib.js:428-533` — nightly/gate/doctor signal shapes.
- `.agents/heal.json` — declared sources.
- `.agents/qa-runs/` — only heal logs; all four artifacts missing.
- `scripts/qa/run-gates.js` — no ledger writer.
- `agent-heal.service` / `agent-heal.timer` — watch-only, hand-written, static.
- `tests/heal.test.js:163-330` — tests build their own artifacts.
- `.agents/features/harness-self-healing/{plan,tests}.md` — promised E2E and
  `.agents/qa-plans/F-076.md` (missing).
