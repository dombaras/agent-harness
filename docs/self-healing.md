# Self-healing loop (F-076, Phases 0–4)

The harness answers one bounded health question, builds a measured baseline,
turns a red signal into one deduped, classified, reproducible work item, and —
only where policy and evidence allow — performs a bounded repair:

```sh
node scripts/heal.js status          # observed? healthy / stale / red / blocked
node scripts/heal.js sources         # per-source reader, producer & artifact freshness
node scripts/heal.js init --with-nightly # seed policy + per-repo systemd --user timers
node scripts/heal.js watch --once    # detect & route red signals (one pass)
node scripts/heal.js watch           # resident loop (one pass every poll)
node scripts/heal.js run             # ingest KPIs + detect/route + one repair pass
node scripts/heal.js run --no-repair # ingest + detect only
node scripts/heal.js report          # 14-day baseline, HHI, top burn driver
node scripts/heal.js plan            # the one permitted action per open signal
node scripts/heal.js playbook list|validate|show
node scripts/heal.js improve         # one eval-backed improvement proposal (human promotes)
node scripts/heal.js pause|resume    # kill switch
node scripts/qa/doctor-artifact.js   # write .agents/qa-runs/doctor/latest.json
npm run test:sources                 # verify policy sources match readers & producers
```

## What exists now

- **Truthful health & source freshness (F-080).** `heal status` (and `orient`)
  never report `healthy` without at least one fresh, valid source artifact: an
  empty or missing-artifact repo reports `unobserved`, and expired artifacts
  report `stale`. `heal sources` lists every configured source with its reader,
  producer script, artifact timestamp, and last signal timestamp.
- **Implemented sources & producers.** `templates/.agents/heal.json` enables
  only the four sources backed by live producers and readers, enforced by
  `npm run test:sources`:
  - `nightly` — `scripts/nightly.js` → `.agents/qa-runs/nightly/latest.json`
  - `gate` — `scripts/qa/run-gates.js` → `.agents/qa-runs/gates/ledger.jsonl`
  - `doctor` — `scripts/qa/doctor-artifact.js` (or `agent-harness doctor --write`) → `.agents/qa-runs/doctor/latest.json`
  - `drift` — `scripts/qa/doctor-artifact.js` → `.agents/qa-runs/doctor/latest.json` (`drift > 0` → T0 `resync`)
- **Per-repo scheduling.** `node scripts/heal.js init [--with-nightly]` installs
  repo-scoped `systemd --user` oneshot timers (`agent-heal-<slug>.timer`,
  `agent-doctor-<slug>.timer`, and `agent-nightly-<slug>.timer`) running
  `heal run` (ingest + detect + bounded repair) with a non-overlapping run lock.
- **Scheduled CI/UAT production (F-109).** The heal timer passes
  `--refresh-sources`, so `heal run` refreshes a missing or stale `ci`/`uat`
  artifact at most once per half-TTL (30 s bound) before ingest. A producer that
  cannot observe (`gh` absent, auth/network failure, UAT unconfigured) writes
  nothing and is reported, so the source stays `unobserved`, never green.
- A local, append-only ledger under `.agents/qa-runs/heal/` in the main
  checkout (shared by worktrees). It stores KPI samples and repair items. A
  corrupt line is quarantined; retention never deletes the audit log.
- A pure decision core (`scripts/qa/heal-lib.js`, `scripts/qa/kpi-lib.js`) with
  policy validation, deterministic risk tiers T0–T3, eligibility budgets,
  breaker/error-budget freezes, the state machine, and the geometric-mean HHI.
- **Detect & route (Phase 1).** `watch` reads the configured sources,
  normalizes and dedupes by `(source, environment, signature)`, classifies the
  signal, selects one deterministic playbook or `escalate`, and writes a bounded
  reproduce-first prompt. A repeated observation updates the same item; it never
  adds a second.
- **One board row per signature.** The row carries a stable marker
  `[heal:<source>:<sig8>]`; a repeat links to it, and an archived signature is
  reopened rather than duplicated. `--no-board` keeps the loop ledger-only.
- `watch` is bounded: `--once` is one poll, `--max-polls` caps a resident run,
  and the kill switch is checked before every poll (a mid-run pause stops the
  loop).
- **Bounded repair (Phase 2).** Project-owned playbooks use validated frontmatter
  and argv commands without a shell. `observe`/`off` detect only; `auto` executes
  T0 playbooks only, while `assist` prepares an isolated worktree and
  reproduce-first handoff. T2/T3 signals never execute, and there is no
  auto-merge path. Attempts and quarantine outcomes are audited; the
  consecutive-failure breaker and in-flight kill-switch polling bound retries
  and interruption (`templates/scripts/qa/heal-lib.js`,
  `templates/scripts/qa/heal-act.js`).
- **Improvement proposal (Phase 4).** `heal improve` turns the health report into
  one bounded, eval-backed proposal: the top KPI shortfall, a counterfactual HHI
  delta if it reaches target, and an independent regression + capability plan.
  It writes `reports/<stamp>/improve.{json,md}`, never edits code, policy,
  evaluator thresholds, or a version, and exits 1 for human approval. `--dry-run`
  writes no artifact; `--min-hhi-delta` sets the "worth doing" bar.

## Policy & planned sources

`.agents/heal.json` is project-owned: missing means `mode: off`; invalid JSON,
an unsafe value (for example `auto_merge_tiers` outside `auto_tiers`), or an
unimplemented source in `sources` refuses with exit 2 (unless
`--allow-planned-sources` is passed explicitly). `templates/.agents/heal.json`
is the seeded default.

Sources not yet wired with live readers/producers are listed under
`planned_sources` (never silently enabled in `sources`):
- `session` (planned: F-080 Phase F — privacy-preserving derived session metrics)

## What comes next

The remaining work is the rest of continuous improvement (candidate authoring and
eval execution stay human-led), session signal ingestion, and fleet governance.
The loop keeps earning trust in order: bounded repair first, then broader
deployment and learning; no auto-land, promotion, or telemetry before the
evidence exists.
