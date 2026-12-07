#!/usr/bin/env node
"use strict";
/*
 * heal — the harness self-healing control loop (F-076).
 *
 * Phase 0 is deliberately read-only: `status`, `kpi`, and `report` answer "is
 * the harness healthy, what is red, and what is the trend" from the existing
 * signal sources. Phase 1 adds `watch`: it detects red nightly/gate/doctor
 * signals, normalizes and dedupes them into one ledger item per signature,
 * files one board row, and writes a bounded reproduce-first prompt. It never
 * repairs, never lands, and never writes product code.
 *
 * Usage:
 *   node scripts/heal.js status  [--json] [--root <dir>] [--heal-dir <dir>]
 *   node scripts/heal.js kpi     [--json] [--since=14d]
 *   node scripts/heal.js report  [--json] [--since=14d] [--no-write]
 *   node scripts/heal.js run     [--dry-run] [--json] [--no-board] [--refresh-sources]
 *   node scripts/heal.js watch   [--once] [--interval 5m] [--max-polls N]
 *   node scripts/heal.js plan    [--json]
 *   node scripts/heal.js pause | resume
 *   node scripts/heal.js playbook [list]
 *   node scripts/heal.js improve   [--json] [--dry-run] [--min-hhi-delta=0.5]
 *
 * Phase 4 `improve` is still human-gated: it proposes one KPI candidate, its
 * expected HHI delta, and an independent eval plan. It never edits code,
 * policy, thresholds, or promotes a version.
 *
 * Exit: 0 handled/healthy, 1 needs work/escalation, 2 invalid/refused.
 */

const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");
const healLib = require("./qa/heal-lib.js");
const kpiLib = require("./qa/kpi-lib.js");
const store = require("./qa/heal-store.js");
const healAct = require("./qa/heal-act.js");
const healSources = require("./qa/heal-sources.js");
const healInit = require("./qa/heal-init.js");
const healImprove = require("./qa/heal-improve.js");

const { inspectSources, runsRoot, formatSourcesResult } = healSources;
const { repoSlug, renderHealUnits, acquireRunLock, releaseRunLock } = healInit;

const POLICY_REL = path.join(".agents", "heal.json");
const DAY_MS = 24 * 60 * 60 * 1000;

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--json") args.json = true;
    else if (a === "--dry-run") args.dryRun = true;
    else if (a === "--no-write") args.noWrite = true;
    else if (a === "--no-board") args.noBoard = true;
    else if (a === "--no-repair") args.noRepair = true;
    else if (a === "--refresh-sources") args.refreshSources = true;
    else if (a === "--once") args.once = true;
    else if (a === "--allow-planned-sources") args.allowPlannedSources = true;
    else if (a === "--no-systemctl") args.noSystemctl = true;
    else if (a === "--with-nightly") args.withNightly = true;
    else if (a === "--force") args.force = true;
    else if (a === "--uninstall") args.uninstall = true;
    else if (a.startsWith("--interval=")) args.interval = a.slice(11);
    else if (a === "--interval") args.interval = argv[++i];
    else if (a.startsWith("--doctor-interval=")) args.doctorInterval = a.slice(18);
    else if (a === "--doctor-interval") args.doctorInterval = argv[++i];
    else if (a.startsWith("--nightly-time=")) args.nightlyTime = a.slice(15);
    else if (a === "--nightly-time") args.nightlyTime = argv[++i];
    else if (a.startsWith("--unit-dir=")) args.unitDir = a.slice(11);
    else if (a === "--unit-dir") args.unitDir = argv[++i];
    else if (a.startsWith("--max-polls=")) args.maxPolls = a.slice(12);
    else if (a === "--max-polls") args.maxPolls = argv[++i];
    else if (a.startsWith("--board-root=")) args.boardRoot = a.slice(13);
    else if (a === "--board-root") args.boardRoot = argv[++i];
    else if (a === "--help" || a === "-h") args.help = true;
    else if (a === "--version") args.version = true;
    else if (a.startsWith("--root=")) args.root = a.slice(7);
    else if (a === "--root") args.root = argv[++i];
    else if (a.startsWith("--heal-dir=")) args.healDir = a.slice(11);
    else if (a === "--heal-dir") args.healDir = argv[++i];
    else if (a.startsWith("--since=")) args.since = a.slice(8);
    else if (a === "--since") args.since = argv[++i];
    else if (a.startsWith("--min-hhi-delta=")) args.minHhiDelta = a.slice(16);
    else if (a === "--min-hhi-delta") args.minHhiDelta = argv[++i];
    else if (a.startsWith("--runtime=")) args.runtime = a.slice(10);
    else if (a === "--runtime") args.runtime = argv[++i];
    else if (a.startsWith("--agent=")) args.agent = a.slice(8);
    else if (a === "--agent") args.agent = argv[++i];
    else if (a === "--no-telemetry") args.noTelemetry = true;
    else if (a.startsWith("--")) args[a.slice(2)] = true;
    else args._.push(a);
  }
  return args;
}

function projectRoot(args) {
  return path.resolve(args.root || process.cwd());
}

function storeOpts(args) {
  return { healDir: args.healDir };
}

/* Read the project policy. No file means `mode: off` (scope §Backward
 * compatible); an invalid file refuses (exit 2) instead of guessing. */
function loadPolicy(root, opts = {}) {
  const file = path.join(root, POLICY_REL);
  let doc = null;
  try {
    doc = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (e) {
    if (e.code === "ENOENT") return { policy: { ...healLib.DEFAULT_POLICY, mode: "off" }, file, exists: false, warnings: [] };
    throw new Error(`${POLICY_REL} is not valid JSON: ${e.message}`);
  }
  const warnings = [];
  const policy = healLib.validatePolicy(doc, {
    allowPlannedSources: opts.allowPlannedSources === true,
    warnings,
  });
  return { policy, file, exists: true, warnings };
}

function savePolicy(root, policy) {
  const file = path.join(root, POLICY_REL);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(policy, null, 2) + "\n", "utf8");
  fs.renameSync(tmp, file);
  return file;
}

function parseSince(value, fallbackDays = 14) {
  if (value == null) return fallbackDays * DAY_MS;
  const m = String(value).match(/^(\d+(?:\.\d+)?)\s*d$/i);
  if (m) return Number(m[1]) * DAY_MS;
  const ms = Date.parse(String(value));
  if (!Number.isFinite(ms)) throw new Error(`invalid --since value: ${value}`);
  return Date.now() - ms > 0 ? Date.now() - ms : ms;
}

/* Current = the latest sample per KPI inside the window. Baseline = the median
 * of samples for the same KPI in the preceding window of equal length. A KPI
 * without a sample stays unobserved (null), never a fabricated pass. */
function metricsFromSamples(samples, opts = {}) {
  const now = opts.now || Date.now();
  const windowMs = opts.windowMs || 14 * DAY_MS;
  const currentStart = now - windowMs;
  const baselineStart = now - 2 * windowMs;
  const current = {};
  const baseline = {};
  const currentAt = {};
  const baselineValues = {};

  for (const s of samples || []) {
    const at = Date.parse(s.at);
    if (!Number.isFinite(at) || typeof s.value !== "number") continue;
    if (at >= currentStart && at <= now) {
      if (!(s.name in current) || at >= (currentAt[s.name] || 0)) {
        current[s.name] = s.value;
        currentAt[s.name] = at;
      }
    } else if (at >= baselineStart && at < currentStart) {
      (baselineValues[s.name] ||= []).push(s.value);
    }
  }
  for (const [name, values] of Object.entries(baselineValues)) {
    baseline[name] = kpiLib.median(values);
  }
  return { current, baseline };
}

function buildReport(root, args, opts = {}) {
  const { policy } = loadPolicy(root, { allowPlannedSources: args.allowPlannedSources });
  const state = store.readState(root, storeOpts(args));
  const now = opts.now || Date.now();
  const windowDays = policy.window_days || 14;
  const windowMs = parseSince(args.since, windowDays);
  const liveTelemetry = opts.skipLiveTelemetry || args.noTelemetry
    ? []
    : telemetrySamples(root, {
        since: args.since || `${Math.max(1, Math.round(windowMs / DAY_MS))}d`,
        runtime: args.runtime,
        now,
        agyRoot: opts.agyRoot || args.agyRoot,
        agyDbPath: opts.agyDbPath || args.agyDbPath,
        brainDir: opts.brainDir || args.brainDir,
        opencodeDb: opts.opencodeDb || args.opencodeDb,
      });
  const allSamples = [...(state.samples || []), ...liveTelemetry];
  const { current, baseline } = metricsFromSamples(allSamples, { now, windowMs });
  const safety = state.safety.length > 0 || healLib.safetyViolation({
    high_risk_auto_lands: Number(current.high_risk_auto_lands || 0),
    unauthorized_writes: Number(current.unauthorized_writes || 0),
  });
  const summary = kpiLib.summarize(current, baseline, {
    windowDays: Math.round(windowMs / DAY_MS),
    safetyViolation: safety,
  });
  const latest = store.readLatest(root, storeOpts(args));
  const trend = latest && latest.hhi != null && summary.hhi != null
    ? Math.round((summary.hhi - latest.hhi) * 100) / 100
    : null;
  return {
    schema: "heal-report/1",
    generated_at: new Date(now).toISOString(),
    mode: policy.mode,
    kill_switch: policy.kill_switch === true,
    window_days: Math.round(windowMs / DAY_MS),
    sample_count: (state.samples || []).length,
    safety_violation: safety,
    hhi: summary.hhi,
    trend,
    subscores: summary.subscores,
    rows: summary.rows,
    top_driver: summary.top_driver,
    unobserved: summary.observed === 0,
    items: {
      open: state.items.filter((it) => !["closed", "quarantined"].includes(it.state)).length,
      total: state.items.length,
    },
  };
}

function formatNumber(row) {
  if (row.value == null) return "—";
  if (row.unit === "ratio") return `${Math.round(row.value * 1000) / 10}%`;
  if (row.unit === "usd") return `$${Math.round(row.value * 100) / 100}`;
  return String(Math.round(row.value * 100) / 100);
}

function reportMarkdown(report) {
  const lines = [];
  lines.push(`# Harness health report — ${report.generated_at.slice(0, 10)}`);
  lines.push("");
  lines.push(`Mode: \`${report.mode}\`${report.kill_switch ? " · **KILL SWITCH**" : ""}`);
  lines.push("");
  lines.push(report.hhi == null
    ? "HHI: **unobserved** (no baseline samples yet — run `heal run` daily)."
    : `HHI: **${report.hhi}**${report.trend != null ? ` (${report.trend >= 0 ? "+" : ""}${report.trend} vs last report)` : ""}${report.safety_violation ? " · **0 due to a safety violation**" : ""}`);
  lines.push("");
  if (report.top_driver) {
    const d = report.top_driver;
    lines.push(`Top burn driver: **${d.label}** — ${formatNumber({ ...d, direction: "down", unit: "ratio" })} vs target ${d.target}${d.infinite ? " (infinite burn)" : ` (burn ${d.burn}×)`}.`);
  } else {
    lines.push("Top burn driver: none observed.");
  }
  lines.push("");
  lines.push("| KPI | current | baseline | target | Δ |");
  lines.push("|---|---|---|---|---|");
  for (const row of report.rows.filter((r) => r.value != null || r.baseline != null)) {
    const delta = row.delta == null ? "—" : `${row.delta >= 0 ? "+" : ""}${row.delta}`;
    lines.push(`| ${row.label} | ${formatNumber(row)} | ${row.baseline == null ? "—" : row.baseline} | ${row.target == null ? "—" : row.target} | ${delta} |`);
  }
  if (!report.rows.some((r) => r.value != null || r.baseline != null)) lines.push("| _no samples yet_ | — | — | — | — |");
  lines.push("");
  lines.push(`Observed ${report.rows.filter((r) => r.value != null).length}/${report.rows.length} catalog KPIs · ${report.items.open} open signal(s).`);
  return lines.join("\n");
}

function jsonOnly(args, value) {
  if (args.json) process.stdout.write(JSON.stringify(value, null, 2) + "\n");
  else process.stdout.write(value + "\n");
}

/* ------------------------------------------------------------- ingestion */

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (_) {
    return null;
  }
}

function nightlySamples(root) {
  const latest = readJson(path.join(root, ".agents", "qa-runs", "nightly", "latest.json"));
  if (!latest) return [];
  const at = latest.stamp || latest.generated_at || latest.at;
  const out = [];
  if (latest.ok === true || latest.ok === false) {
    out.push({ at, source: "nightly", name: "nightly_pass", value: latest.ok ? 1 : 0, unit: "ratio" });
  }
  const journeys = Array.isArray(latest.journeys) ? latest.journeys : Array.isArray(latest.phases) ? latest.phases : [];
  for (const j of journeys) {
    if (j && typeof j.ok === "boolean" && j.name) {
      out.push({ at, source: "nightly", name: "nightly_journey_pass", value: j.ok ? 1 : 0, unit: "ratio", ok: j.ok });
    }
  }
  return out.filter((s) => s.at);
}

function feedbackSamples(root) {
  const file = path.join(root, ".agents", "qa-runs", "feedback", "ledger.jsonl");
  const { events } = store.readJsonl(file);
  if (!events.length) return [];
  const out = [];
  let failures = 0;
  let flakes = 0;
  for (const e of events) {
    const item = e.item || e;
    if (!item || !item.class) continue;
    if (item.class === "flake") flakes += 1;
    if (e.type === "item" || item.signature) failures += 1;
    if (e.type === "safety" || item.class === "security") {
      out.push({ at: e.at, source: "feedback", name: "security_signals", value: 1, unit: "count" });
    }
  }
  if (failures) out.push({ at: new Date().toISOString(), source: "feedback", name: "flake_rate", value: flakes / failures, unit: "ratio" });
  return out;
}

function gatesSamples(root) {
  const file = path.join(root, ".agents", "qa-runs", "gates", "ledger.jsonl");
  const { events } = store.readJsonl(file);
  const out = [];
  for (const e of events) {
    if (!e || !e.phase || !e.result) continue;
    out.push({ at: e.at, source: "gate", name: "gate_pass_rate", value: e.result === "pass" ? 1 : 0, unit: "ratio" });
  }
  return out;
}

function doctorSamples(root) {
  const file = path.join(root, ".agents", "qa-runs", "doctor", "latest.json");
  const latest = readJson(file);
  if (!latest) return [];
  const at = latest.at || latest.generated_at;
  const out = [];
  if (typeof latest.ok === "boolean") out.push({ at, source: "doctor", name: "doctor_pass_rate", value: latest.ok ? 1 : 0, unit: "ratio" });
  if (typeof latest.drift === "number") out.push({ at, source: "doctor", name: "drift_count", value: latest.drift, unit: "count" });
  return out.filter((s) => s.at);
}

function telemetrySamples(root, opts = {}) {
  try {
    const ps = require("./qa/provider-stats.js");
    const sr = require("./qa/session-recon.js");
    const since = opts.since || "14d";
    const runtime = opts.runtime || "all";
    const collectOpts = {
      root,
      since,
      runtime,
      now: opts.now,
      agyRoot: opts.agyRoot,
      agyDbPath: opts.agyDbPath,
      brainDir: opts.brainDir,
      dbPath: opts.opencodeDb,
    };
    const stats = ps.collectStats(collectOpts);
    if (!stats || !Array.isArray(stats.sessions) || stats.sessions.length === 0) return [];
    const thresholds = ps.readThresholds(root);
    const tiers = (stats.meta && stats.meta.modelTiers) || ps.readModelTiers(root);
    const agg = ps.aggregateSessions(stats.sessions, {
      stuck: (stats.meta && stats.meta.stuck) || thresholds.stuck,
      softTurnBudget: stats.meta && stats.meta.softTurnBudget,
      opportunisticModels: tiers.opportunistic,
      escalationModels: tiers.escalation,
    });
    let reconAgg = null;
    try {
      const recon = sr.collectRecon(collectOpts);
      reconAgg = sr.analyze(recon);
    } catch (_) {
      reconAgg = null;
    }
    const at = new Date(opts.now || Date.now()).toISOString();
    return kpiLib.extractTelemetrySamples({ providerStats: { aggregates: agg }, reconAgg }, { at });
  } catch (_) {
    return [];
  }
}

function ingest(root, args) {
  const samples = [
    ...nightlySamples(root),
    ...feedbackSamples(root),
    ...gatesSamples(root),
    ...doctorSamples(root),
    ...telemetrySamples(root, {
      since: args.since,
      runtime: args.runtime,
      agyRoot: args.agyRoot,
      agyDbPath: args.agyDbPath,
      brainDir: args.brainDir,
      opencodeDb: args.opencodeDb,
    }),
  ];
  const written = [];
  if (!args.dryRun) {
    for (const sample of samples) {
      try {
        store.recordSample(root, sample, storeOpts(args));
        written.push(sample);
      } catch (_) {
        /* one malformed source fact never blocks the pass */
      }
    }
    if (!args.noWrite) store.refreshState(root, storeOpts(args));
  }
  return { samples, written };
}

/* ------------------------------------------------- Phase 1: detect & route */

function parseInterval(value, fallbackSec) {
  if (value == null) return Math.max(1, Number(fallbackSec) || 300) * 1000;
  const m = /^(\d+)([smh])$/.exec(String(value));
  if (!m) throw new Error(`watch: invalid --interval "${value}" (use 30s, 5m, 1h)`);
  return Number(m[1]) * ({ s: 1000, m: 60000, h: 3600000 }[m[2]]);
}

/* Pull the configured sources. Every reader is defensive: a missing or
 * malformed artifact is "no signal", never a crash and never a fabricated red. */
function readSourceSignals(root, policy) {
  const sources = new Set(Array.isArray(policy.sources) ? policy.sources : []);
  const runs = runsRoot(root);
  const out = [];
  if (sources.has("nightly")) {
    const latest = readJson(path.join(runs, "nightly", "latest.json"));
    out.push(...healLib.nightlySignals(latest, { pointer: latest && latest.reportRel ? latest.reportRel : null }));
  }
  if (sources.has("gate")) {
    const { events } = store.readJsonl(path.join(runs, "gates", "ledger.jsonl"), { quarantine: false });
    out.push(...healLib.gateSignals(events));
  }
  if (sources.has("doctor") || sources.has("drift")) {
    const latest = readJson(path.join(runs, "doctor", "latest.json"));
    out.push(...healLib.doctorSignals(latest));
  }
  if (sources.has("ci")) {
    const latest = readJson(path.join(runs, "ci", "latest.json"));
    out.push(...healLib.ciSignals(latest));
  }
  if (sources.has("uat")) {
    const latest = readJson(path.join(runs, "uat", "latest.json"));
    out.push(...healLib.uatSignals(latest));
  }
  return out;
}

/* Green observations that can resolve earlier routed items. A reader's absent
 * signal is not proof of green, so only an explicit timestamped pass qualifies. */
function readSourceResolutions(root, policy) {
  const sources = new Set(Array.isArray(policy.sources) ? policy.sources : []);
  const runs = runsRoot(root);
  const out = [];
  if (sources.has("nightly")) {
    const latest = readJson(path.join(runs, "nightly", "latest.json"));
    out.push(...healLib.nightlyResolutions(latest));
  }
  if (sources.has("gate")) {
    const { events } = store.readJsonl(path.join(runs, "gates", "ledger.jsonl"), { quarantine: false });
    out.push(...healLib.gateResolutions(events));
  }
  if (sources.has("doctor") || sources.has("drift")) {
    const latest = readJson(path.join(runs, "doctor", "latest.json"));
    out.push(...healLib.doctorResolutions(latest).filter((res) => sources.has(res.source)));
  }
  return out;
}

/* Producer refresh: a reader can only observe a source if something writes its
 * artifact. The timer-driven `heal run --refresh-sources` refreshes a
 * missing/stale producer artifact at most once per half-TTL. A producer that
 * cannot observe writes nothing (exit 2) and is reported, never faked green. */
const PRODUCERS = {
  ci: { script: path.join("scripts", "qa", "ci-artifact.js"), artifact: path.join("ci", "latest.json"), ttlSec: 21600 },
  uat: { script: path.join("scripts", "qa", "uat-artifact.js"), artifact: path.join("uat", "latest.json"), ttlSec: 21600 },
};

function producerRefreshPlan(root, policy, now = Date.now()) {
  const sources = new Set(Array.isArray(policy.sources) ? policy.sources : []);
  const runs = runsRoot(root);
  const plan = [];
  for (const [source, spec] of Object.entries(PRODUCERS)) {
    if (!sources.has(source)) continue;
    const artifact = path.join(runs, spec.artifact);
    let mtime = 0;
    try { mtime = fs.statSync(artifact).mtimeMs; } catch (_) { /* missing = due */ }
    const ttlSec = Number((policy.source_freshness_sec || {})[source] || spec.ttlSec) || spec.ttlSec;
    if (!mtime || now - mtime >= (ttlSec * 1000) / 2) {
      plan.push({ source, script: path.join(root, spec.script), artifact, reason: mtime ? "stale" : "missing" });
    }
  }
  return plan;
}

function refreshProducerArtifacts(root, policy, opts = {}) {
  const now = opts.now == null ? Date.now() : opts.now;
  const results = [];
  for (const p of producerRefreshPlan(root, policy, now)) {
    if (!fs.existsSync(p.script)) {
      results.push({ source: p.source, ok: false, reason: "producer-missing" });
      continue;
    }
    const r = spawnSync(process.execPath, [p.script, "--root", root], {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "ignore", "pipe"],
      timeout: 30000,
    });
    results.push({
      source: p.source,
      ok: r.status === 0,
      exit: r.status == null ? null : r.status,
      reason: r.status === 0 ? null : tailOut(r.stderr) || `exit ${r.status}`,
    });
  }
  return results;
}

function boardRoot(root, args) {
  return args.boardRoot ? path.resolve(args.boardRoot) : store.mainCheckout(path.resolve(root));
}

function tailOut(text, lines = 2) {
  return String(text || "").trim().split(/\r?\n/).slice(-lines).join(" ");
}

/* Read the whole board so a repeated signature links/reopens instead of filing
 * a second row. The CLI is the canonical board writer (ADR 0001). */
function boardRows(root) {
  const script = path.join(__dirname, "backlog.js");
  if (!fs.existsSync(script)) return { ok: false, rows: [], error: "scripts/backlog.js not found" };
  const r = spawnSync(process.execPath, [script, "list", "--all", "--json", "--root", root], {
    cwd: root,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 20000,
  });
  if (r.status !== 0) return { ok: false, rows: [], error: tailOut(r.stderr) || `exit ${r.status}` };
  try {
    const doc = JSON.parse(r.stdout || "[]");
    if (Array.isArray(doc)) return { ok: true, rows: doc, error: null };
    const rows = [];
    for (const section of ["inprogress", "queued", "open", "frozen", "archive"]) {
      for (const row of doc[section] || []) rows.push({ id: row.id, section, task: row.task || "", closed: row.closed || row.handoff || "" });
    }
    return { ok: true, rows, error: null };
  } catch (e) {
    return { ok: false, rows: [], error: `unreadable board: ${e.message}` };
  }
}

function applyBoard(items, root, args) {
  if (args.noBoard || !items.length) return [];
  const board = boardRoot(root, args);
  const script = path.join(__dirname, "backlog.js");
  const snapshot = boardRows(board);
  if (!snapshot.ok) {
    console.warn(`heal: board unavailable (${snapshot.error}) — the ledger still holds the item(s)`);
    return [];
  }
  const rows = snapshot.rows;
  const applied = [];
  for (const item of items) {
    const decision = healLib.buildBoardAction(item, rows);
    if (decision.action === "link") {
      applied.push({ ...decision, ok: true, out: "already tracked", item: item.id });
      continue;
    }
    const argv =
      decision.action === "add"
        ? ["add", decision.task, "--p", decision.priority, "--evidence", decision.evidence]
        : ["reopen", decision.id, "--reason", decision.reason, "--p", decision.priority || "P1"];
    const r = spawnSync(process.execPath, [script, ...argv, "--root", board], {
      cwd: board,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 30000,
    });
    const ok = r.status === 0;
    const out = tailOut(ok ? r.stdout : r.stderr) || `exit ${r.status}`;
    if (ok && decision.action === "add") {
      const id = (/(F-\d+)/.exec(out) || [])[1];
      if (id) rows.push({ id, section: "open", task: decision.task });
    }
    applied.push({ ...decision, ok, out, item: item.id });
  }
  return applied;
}

/* A resolved item owns no open row. Archive the marker row with the resolution
 * note (never delete it); a recurrence reopens the same row by marker. Scanning
 * every resolved item (not only this pass) closes rows stranded by an earlier
 * pass whose board write was unavailable. */
function applyBoardResolutions(items, root, args) {
  if (args.noBoard || !items.length) return [];
  const board = boardRoot(root, args);
  const script = path.join(__dirname, "backlog.js");
  const snapshot = boardRows(board);
  if (!snapshot.ok) {
    console.warn(`heal: board unavailable (${snapshot.error}) — the ledger still holds the item(s)`);
    return [];
  }
  const rows = snapshot.rows;
  const applied = [];
  for (const item of items) {
    const decision = healLib.buildBoardResolveAction(item, rows);
    if (decision.action !== "archive") continue;
    const r = spawnSync(process.execPath, [script, "archive", decision.id, "--closed", decision.reason, "--root", board], {
      cwd: board,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 30000,
    });
    const ok = r.status === 0;
    if (ok) {
      const row = rows.find((x) => x.id === decision.id);
      if (row) row.section = "archive";
    }
    applied.push({ ...decision, ok, out: tailOut(ok ? r.stdout : r.stderr) || `exit ${r.status}`, item: item.id });
  }
  return applied;
}

/* A green rerun of the same check makes earlier routed items stale. Close those
 * items (never delete them) so status/repair stop replaying a failure that no
 * longer reproduces. A recurrence reopens the same item in recordItem. */
/* Every closed-resolved item is reconciled, not only this pass's: an earlier
 * pass may have closed the item while the board write was unavailable. */
function resolvedBoardItems(root, args) {
  const state = store.readState(root, storeOpts(args));
  return state.items.filter((item) => item.state === "closed" && item.outcome && item.outcome.kind === "resolved");
}

function resolveItems(root, policy, args) {
  const resolutions = readSourceResolutions(root, policy);
  if (!resolutions.length) return [];
  const state = store.readState(root, storeOpts(args));
  const byTest = new Map(resolutions.map((res) => [res.test, res]));
  const resolved = [];
  for (const item of state.items) {
    if (["closed", "quarantined"].includes(item.state)) continue;
    const res = byTest.get(item.test);
    if (!res) continue;
    const seen = Date.parse(item.last_seen || "");
    if (!Number.isFinite(seen) || res.at <= seen) continue;
    const at = res.observed_at || new Date(res.at).toISOString();
    resolved.push(store.updateItem(root, {
      ...item,
      state: "closed",
      outcome: { kind: "resolved", reason: res.reason ? `${res.reason} at ${at}` : `${res.test} passed at ${at}`, source: res.source, resolved_at: at },
    }, storeOpts(args)));
  }
  return resolved;
}

/* One bounded pass: read -> normalize -> dedupe -> route -> persist -> board.
 * No repair path exists here by design; observe/assist/auto only differ in what
 * a later phase may do with the routed item. */
function watchOnce(root, policy, args, now = Date.now()) {
  if (policy.kill_switch) return { refused: "kill switch is engaged", items: [], created: 0, resolved: [], board: [] };
  if (policy.mode === "off") return { refused: "mode is off", items: [], created: 0, resolved: [], board: [] };
  const items = healLib.normalizeSignals(readSourceSignals(root, policy), { now, policy });
  if (args.dryRun) return { refused: null, items, created: 0, resolved: [], board: [], dry_run: true };
  const recorded = [];
  let created = 0;
  for (const item of items) {
    try {
      const result = store.recordItem(root, item, { ...storeOpts(args), now });
      if (result.created) created += 1;
      recorded.push(result.item);
    } catch (_) {
      /* one malformed item never blocks the pass */
    }
  }
  const resolved = resolveItems(root, policy, args);
  const resolvedBoard = resolvedBoardItems(root, args);
  const board = [...applyBoard(recorded, root, args), ...applyBoardResolutions(resolvedBoard, root, args)];
  return { refused: null, items: recorded, created, resolved, board };
}

/* ------------------------------------------------- Phase 2: bounded repair */

/* A policy that turns invalid mid-attempt is a safe abort: we cannot prove the
 * kill switch is off, so we stop. */
function repairShouldAbort(root) {
  return () => {
    try {
      return loadPolicy(root).policy.kill_switch === true;
    } catch (_) {
      return true;
    }
  };
}

function burnFreeze(report, policy) {
  const burn = report && report.top_driver ? Number(report.top_driver.burn) : null;
  return !!(
    policy.error_budget?.freeze_auto_land &&
    report && report.unobserved !== true &&
    burn != null && Number.isFinite(burn) &&
    burn > policy.error_budget.burn_rate_freeze
  );
}

/* One bounded repair pass: re-read state, respect the error budget, choose the
 * highest-value eligible item, and take exactly one action. T0 commands run
 * only in `auto`; T1 becomes an isolated worktree + handoff; T2/T3 never act. */
async function repairPass(root, policy, args, now = Date.now()) {
  if (args.noRepair) return { status: "disabled", reason: "--no-repair" };
  if (policy.mode === "off" || policy.mode === "observe") return { status: "read-only", reason: `mode ${policy.mode} never repairs` };
  if (policy.kill_switch) return { status: "refused", reason: "kill switch is engaged" };
  /* A typo in the runtime choice refuses before any work is done. */
  if (args.agent) healAct.resolveRepairRuntime(args.agent, policy);

  let state = store.readState(root, storeOpts(args));
  const open = state.items.filter((it) => !["closed", "quarantined"].includes(it.state));
  if (!open.length) return { status: "idle", reason: "no open signals" };

  const report = buildReport(root, args, { now });
  const frozen = burnFreeze(report, policy);
  if (frozen !== state.error_budget_frozen && !args.dryRun) {
    store.appendEvent(root, {
      type: "error_budget",
      at: new Date(now).toISOString(),
      frozen,
      reason: frozen ? `burn ${report.top_driver.burn}× > ${policy.error_budget.burn_rate_freeze}×` : "burn under the freeze threshold",
    }, storeOpts(args));
    state = store.readState(root, storeOpts(args));
  }
  if (args.dryRun) return { status: "dry-run", frozen, reason: "no action taken" };

  const books = healAct.loadPlaybooks(root, policy);
  const tierRank = { T0: 0, T1: 1, T2: 2, T3: 3 };
  const sevRank = { P1: 0, P2: 1, P3: 2, P4: 3 };
  const ordered = [...open].sort((a, b) =>
    (tierRank[a.tier] ?? 9) - (tierRank[b.tier] ?? 9) || (sevRank[a.severity] ?? 9) - (sevRank[b.severity] ?? 9));

  let lastReason = "no eligible action";
  for (const candidate of ordered) {
    const item = state.items.find((it) => it.id === candidate.id) || candidate;
    const decision = healLib.repairDecision(item, policy, state, now, books.byAction);
    if (decision.kind === "none") {
      lastReason = `${item.id}: ${decision.reason}`;
      continue;
    }
    if (decision.kind === "command") {
      const result = await healAct.attempt(root, item, decision.playbook, policy, {
        ...storeOpts(args), now, state, shouldAbort: repairShouldAbort(root),
      });
      if (result.refused) return { status: "refused", reason: result.refused, decision };
      return {
        status: "attempted",
        action: decision.action,
        outcome: result.item.outcome,
        item: result.item.id,
        exit_code: result.attempt.exit_code,
        duration_ms: result.attempt.duration_ms,
        breaker: result.breaker,
        playbook_errors: books.errors,
      };
    }
    if (decision.kind === "prepare") {
      /* The default stays the human-approval stop. Only an explicit `--agent`
       * runs a model, and it still ends at `verified`/`escalated` for a human. */
      if (args.agent) {
        const playbook = books.byAction[decision.action] || null;
        const result = await healAct.dispatchT1(root, item, playbook, policy, {
          ...storeOpts(args), now, agent: args.agent, state, shouldAbort: repairShouldAbort(root),
        });
        if (result.refused) return { status: "refused", reason: result.refused, decision };
        return {
          status: "dispatched",
          action: "dispatch",
          runtime: result.runtime,
          verified: result.verified === true,
          outcome: result.item.outcome,
          item: result.item.id,
          state: result.item.state,
          worktree: result.worktree,
          handoff: result.handoff,
          failover: result.failover || null,
          verification: result.verification || null,
        };
      }
      const result = healAct.prepareT1(root, item, policy, { ...storeOpts(args), now });
      if (result.refused) return { status: "refused", reason: result.refused, decision };
      return { status: "prepared", action: "patch", item: result.item.id, worktree: result.worktree, handoff: result.handoff, error: result.error };
    }
    if (decision.kind === "quarantine") {
      const result = healAct.quarantine(root, item, decision.reason, { ...storeOpts(args), now });
      if (result.refused) return { status: "refused", reason: result.refused, decision };
      return { status: "quarantined", action: "quarantine", item: result.item.id };
    }
  }
  return { status: "blocked", reason: lastReason, playbook_errors: books.errors };
}

async function cmdWatch(root, args) {
  const loaded = loadPolicy(root, { allowPlannedSources: args.allowPlannedSources });
  if (loaded.policy.kill_switch) return { code: 2, out: "heal watch refused: kill switch is engaged" };
  if (loaded.policy.mode === "off") return { code: 2, out: "heal watch refused: mode is off (add .agents/heal.json or `heal resume`)" };
  for (const w of loaded.warnings || []) console.warn(`heal warning: ${w}`);
  const lockFile = acquireRunLock(root, storeOpts(args));
  try {
    const interval = parseInterval(args.interval, loaded.policy.poll_interval_sec);
    const polls = args.once ? 1 : Math.max(1, Number(args.maxPolls) || Math.max(1, Math.ceil((60 * 60 * 1000) / interval)));
    const events = [];
    let needsWork = false;
    let refused = null;
    for (let i = 0; i < polls; i += 1) {
      const current = loadPolicy(root, { allowPlannedSources: args.allowPlannedSources }).policy;
      if (current.kill_switch) {
        events.push({ poll: i + 1, refused: "kill switch engaged mid-watch", items: [], created: 0, board: [] });
        needsWork = true;
        refused = "kill switch engaged mid-watch";
        break;
      }
      const pass = watchOnce(root, current, args, Date.now());
      const repair = pass.refused ? { status: "refused", reason: pass.refused } : await repairPass(root, current, args, Date.now());
      events.push({ poll: i + 1, ...pass, repair });
      if (pass.items.length) needsWork = true;
      if (repair.status === "attempted" && repair.outcome !== "resolved") needsWork = true;
      if (repair.status === "refused" || repair.outcome === "aborted") {
        needsWork = true;
        refused = repair.reason || repair.outcome;
        break;
      }
      if (i + 1 < polls) spawnSync(process.execPath, ["-e", `setTimeout(()=>{},${interval})`], { timeout: interval + 5000 });
    }
    const summary = {
      schema: "heal-watch/1",
      mode: loaded.policy.mode,
      polls: events.length,
      signals: events.reduce((n, e) => n + (e.items || []).length, 0),
      created: events.reduce((n, e) => n + (e.created || 0), 0),
      events,
    };
    if (args.json) return { code: needsWork ? 1 : 0, out: JSON.stringify(summary, null, 2) };
    const lines = [`heal watch — ${loaded.policy.mode}${events.length === 1 ? " (one pass)" : ""}`];
    for (const event of events) {
      if (event.refused) lines.push(`  poll ${event.poll}: refused — ${event.refused}`);
      else {
        lines.push(`  poll ${event.poll}: ${event.items.length} signal(s), ${event.created} new`);
        for (const item of event.items) lines.push(`    ${item.id} [${item.tier}] ${item.playbook} — ${item.title}`);
        for (const b of event.board) if (b.action !== "link") lines.push(`    board: ${b.action} ${b.id || ""} ${b.ok ? "ok" : "FAILED"}`);
      }
    }
    return { code: needsWork ? 1 : 0, out: lines.join("\n") };
  } finally {
    releaseRunLock(lockFile);
  }
}

/* ------------------------------------------------------------- commands */

function statusSnapshot(root, opts = {}) {
  const { policy, exists, warnings } = loadPolicy(root, { allowPlannedSources: opts.allowPlannedSources });
  const state = store.readState(root, { healDir: opts.healDir });
  const latest = store.readLatest(root, { healDir: opts.healDir });
  const report = latest ? store.readJson(path.join(store.storePaths(root, { healDir: opts.healDir }).dir, latest.report), null) : null;
  const sourceHealth = inspectSources(root, policy, state, { now: opts.now });
  const status = healLib.statusSummary(state, policy, {
    report,
    sourceHealth,
    at: new Date(opts.now || Date.now()).toISOString(),
  });
  const line = healLib.statusLine(status);
  return { status, line, policy, exists, warnings, sourceHealth };
}

function cmdStatus(root, args) {
  let snap;
  try {
    snap = statusSnapshot(root, { allowPlannedSources: args.allowPlannedSources, healDir: args.healDir });
  } catch (e) {
    return { code: 2, out: `heal status refused: ${e.message}` };
  }
  const { status, line, exists, warnings } = snap;
  for (const w of warnings || []) console.warn(`heal warning: ${w}`);
  const unhealthy = status.mode !== "off" && status.healthy !== true;
  if (args.json) {
    return {
      code: unhealthy ? 1 : 0,
      out: JSON.stringify({ ...status, policy_exists: exists, warnings, line }, null, 2),
    };
  }
  const lines = [line];
  if (!exists) lines.push("  (no .agents/heal.json — loop is off; run `heal init` or add a policy to observe)");
  if (status.mode !== "off") {
    if (!status.observed) lines.push("  observed: false (no source artifacts have produced a valid observation yet)");
    else if (status.last_observation_at) lines.push(`  last observation: ${status.last_observation_at}`);
    if (status.stale_sources && status.stale_sources.length) lines.push(`  stale: ${status.stale_sources.join(", ")}`);
    if (status.invalid_sources && status.invalid_sources.length) lines.push(`  invalid: ${status.invalid_sources.join(", ")}`);
    if (status.unobserved_sources && status.unobserved_sources.length) lines.push(`  unobserved sources: ${status.unobserved_sources.join(", ")}`);
  }
  if (status.red.length) lines.push(`  red: ${status.red.map((r) => `${r.source}:${r.title} [${r.tier}]`).join("; ")}`);
  if (status.blocked_items.length) lines.push(`  blocked: ${status.blocked_items.map((b) => `${b.title} (${b.reason})`).join("; ")}`);
  return { code: unhealthy ? 1 : 0, out: lines.join("\n") };
}

function cmdSources(root, args) {
  const { policy, exists, warnings } = loadPolicy(root, { allowPlannedSources: args.allowPlannedSources });
  const state = store.readState(root, storeOpts(args));
  return formatSourcesResult(root, policy, exists, warnings, state, args);
}

function cmdKpi(root, args) {
  const report = buildReport(root, args);
  if (args.json) return { code: report.unobserved ? 1 : 0, out: JSON.stringify(report, null, 2) };
  const lines = [`heal kpi — ${report.window_days}d window${report.unobserved ? " (no samples yet)" : ""}`];
  for (const row of report.rows.filter((r) => r.value != null || r.baseline != null)) {
    lines.push(`  ${row.id.padEnd(26)} ${formatNumber(row).padStart(8)}  target ${row.target == null ? "—" : row.target}  Δ ${row.delta == null ? "—" : row.delta}`);
  }
  if (report.unobserved) lines.push("  run `heal run` against a repo with nightly/gate/doctor artifacts to collect a baseline.");
  return { code: report.unobserved ? 1 : 0, out: lines.join("\n") };
}

function cmdReport(root, args) {
  const report = buildReport(root, args);
  report.markdown = reportMarkdown(report);
  let written = null;
  if (!args.noWrite) {
    written = store.writeReport(root, report, storeOpts(args));
    if (!args.json) {
      // eslint-disable-next-line no-console
      console.error(`report: ${written.jsonPath}`);
    }
  }
  if (args.json) return { code: 0, out: JSON.stringify({ ...report, written: written ? { json: written.jsonPath, markdown: written.mdPath } : null }, null, 2) };
  return { code: 0, out: report.markdown };
}

async function cmdRun(root, args) {
  const { policy, warnings } = loadPolicy(root, { allowPlannedSources: args.allowPlannedSources });
  for (const w of warnings || []) console.warn(`heal warning: ${w}`);
  const lockFile = acquireRunLock(root, storeOpts(args));
  try {
    const producers = args.refreshSources && !args.dryRun ? refreshProducerArtifacts(root, policy) : null;
    const ingestResult = ingest(root, args);
    const detected = watchOnce(root, policy, args);
    const repair = await repairPass(root, policy, args, Date.now());
    const state = store.readState(root, storeOpts(args));
    const pruned = args.dryRun ? null : store.prune(root, policy, storeOpts(args));
    const report = buildReport(root, { ...args, since: args.since });
    if (!args.dryRun && !args.noWrite && report.sample_count > 0) {
      report.markdown = reportMarkdown(report);
      store.writeReport(root, report, storeOpts(args));
    }
    const out = {
      schema: "heal-run-pass/1",
      mode: policy.mode,
      dry_run: args.dryRun === true,
      samples_seen: ingestResult.samples.length,
      samples_written: ingestResult.written.length,
      signals_detected: detected.items.length,
      signals_new: detected.created,
      signals_resolved: (detected.resolved || []).length,
      producers,
      detection: detected.refused || (args.dryRun ? "dry-run" : "ok"),
      board_rows: (detected.board || []).filter((b) => b.action === "add" && b.ok).length,
      board_resolved: (detected.board || []).filter((b) => b.action === "archive" && b.ok).length,
      items_open: state.items.filter((it) => !["closed", "quarantined"].includes(it.state)).length,
      pruned,
      hhi: report.hhi,
      top_driver: report.top_driver,
      repair,
    };
    const code = repair.status === "refused" ? 2
      : repair.status === "dispatched" ? (repair.verified ? 0 : 1)
        : repair.status === "attempted" && repair.outcome !== "resolved" ? 1 : 0;
    if (args.json) return { code, out: JSON.stringify(out, null, 2) };
    const repairLine = repair.status === "attempted"
      ? `  repair: ${repair.action} ${repair.outcome} (exit ${repair.exit_code}, ${repair.duration_ms}ms)`
      : repair.status === "dispatched"
        ? `  repair: ${repair.runtime} ${repair.outcome}${repair.verified ? " (verified in worktree)" : ` — ${repair.worktree}`}`
        : repair.status === "prepared"
        ? `  repair: T1 prepared — ${repair.worktree || repair.error}`
        : repair.status === "quarantined"
          ? `  repair: quarantined ${repair.item}`
          : `  repair: ${repair.status} — ${repair.reason || ""}`;
    return {
      code,
      out: [
        `heal run — ${policy.mode}${args.dryRun ? " (dry-run)" : ""}`,
        `  samples: ${out.samples_written}/${out.samples_seen} written`,
        `  signals: ${out.signals_detected} detected, ${out.signals_new} new${out.signals_resolved ? `, ${out.signals_resolved} resolved by green rerun` : ""}${out.detection !== "ok" ? ` (${out.detection})` : ""}`,
        ...(producers ? [`  producers: ${producers.length ? producers.map((p) => `${p.source} ${p.ok ? "refreshed" : `unobserved (${p.reason})`}`).join(", ") : "none due"}`] : []),
        `  open signals: ${out.items_open}`,
        `  HHI: ${out.hhi == null ? "unobserved" : out.hhi}${out.top_driver ? ` · top driver: ${out.top_driver.label} (${out.top_driver.infinite ? "∞" : out.top_driver.burn + "×"})` : ""}`,
        repairLine,
      ].join("\n"),
    };
  } finally {
    releaseRunLock(lockFile);
  }
}

function cmdPlan(root, args) {
  const { policy } = loadPolicy(root, { allowPlannedSources: args.allowPlannedSources });
  const state = store.readState(root, storeOpts(args));
  const books = healAct.loadPlaybooks(root, policy);
  const open = state.items.filter((it) => !["closed", "quarantined"].includes(it.state));
  const plan = open.map((item) => {
    const decision = healLib.repairDecision(item, policy, state, Date.now(), books.byAction);
    return {
      id: item.id,
      tier: item.tier,
      state: item.state,
      action: decision.action,
      kind: decision.kind,
      eligible: decision.eligible,
      reason: decision.reason,
    };
  });
  if (args.json) return { code: plan.length ? 1 : 0, out: JSON.stringify({ schema: "heal-plan/1", mode: policy.mode, items: plan, playbook_errors: books.errors }, null, 2) };
  if (!plan.length) return { code: 0, out: "heal plan — no open signals" };
  return {
    code: 1,
    out: ["heal plan", ...plan.map((p) => `  ${p.id} [${p.tier}] ${p.action}/${p.kind} — ${p.eligible ? p.reason : `blocked: ${p.reason}`}`)].join("\n"),
  };
}

function setKillSwitch(root, args, value) {
  const loaded = loadPolicy(root, { allowPlannedSources: args.allowPlannedSources });
  const policy = { ...loaded.policy, kill_switch: value };
  const file = savePolicy(root, policy);
  store.appendAudit(root, { kind: value ? "pause" : "resume", actor: "cli", policy: file }, storeOpts(args));
  return { code: 0, out: `heal ${value ? "paused" : "resumed"} — kill_switch=${value} (${file})` };
}

function cmdPlaybook(root, args) {
  const { policy } = loadPolicy(root, { allowPlannedSources: args.allowPlannedSources });
  const loaded = healAct.loadPlaybooks(root, policy);
  const sub = args._[1] || "list";
  if (sub === "validate") {
    if (loaded.errors.length) {
      return { code: 2, out: ["heal playbook validate — refused", ...loaded.errors.map((e) => `  ${e.file}: ${e.error}`)].join("\n") };
    }
    return { code: 0, out: `heal playbook validate — ${loaded.playbooks.length} valid (${loaded.dir})` };
  }
  if (sub === "show") {
    const action = args._[2];
    const playbook = action ? loaded.byAction[action] : null;
    if (!playbook) return { code: 2, out: `heal playbook show — no playbook for ${action || "(missing action)"}` };
    return { code: 0, out: args.json ? JSON.stringify(playbook, null, 2) : [`${playbook.name} — ${playbook.action}${playbook.enabled ? "" : ` (disabled: ${playbook.disabled_reason})`}`, `  command: ${playbook.command.join(" ") || "—"}`, `  timeout: ${playbook.timeout_sec}s · verify: ${playbook.verify}`, playbook.description ? `  ${playbook.description}` : ""].filter(Boolean).join("\n") };
  }
  if (args.json) return { code: loaded.errors.length ? 2 : 0, out: JSON.stringify({ schema: "heal-playbooks/1", dir: loaded.dir, playbooks: loaded.playbooks, errors: loaded.errors }, null, 2) };
  const lines = [`heal playbook — ${loaded.dir}`];
  if (!loaded.playbooks.length) lines.push("  none (add <action>.md with a frontmatter command)");
  for (const pb of loaded.playbooks) {
    lines.push(`  ${pb.action.padEnd(16)} ${pb.enabled ? "enabled " : "disabled"} ${pb.command.join(" ") || pb.disabled_reason || ""}`);
  }
  for (const e of loaded.errors) lines.push(`  INVALID ${e.file}: ${e.error}`);
  return { code: loaded.errors.length ? 2 : 0, out: lines.join("\n") };
}

/* Phase 4: one eval-backed improvement proposal. Read-only apart from the
 * proposal artifact under reports/<stamp>/. A human owns promotion, so a valid
 * proposal exits 1 (needs work) and never claims success. */
function cmdImprove(root, args) {
  const { policy } = loadPolicy(root, { allowPlannedSources: args.allowPlannedSources });
  const minHhiDelta = args.minHhiDelta == null ? undefined : Number(args.minHhiDelta);
  if (minHhiDelta != null && !Number.isFinite(minHhiDelta)) {
    return { code: 2, out: `heal improve — refused: invalid --min-hhi-delta ${args.minHhiDelta}` };
  }
  const report = buildReport(root, args, { skipLiveTelemetry: args.noTelemetry === true });
  const decision = healImprove.proposeImprovement(report, policy, {
    now: Date.now(),
    minHhiDelta,
  });
  if (!decision.ok) return { code: 2, out: `heal improve — refused: ${decision.reason}` };
  const proposal = decision.proposal;
  let artifact = null;
  if (!args.dryRun) {
    const paths = store.storePaths(root, storeOpts(args));
    const stamp = proposal.generated_at.replace(/[:.]/g, "-");
    const dir = path.join(paths.reports, stamp);
    fs.mkdirSync(dir, { recursive: true });
    const jsonPath = path.join(dir, "improve.json");
    const mdPath = path.join(dir, "improve.md");
    store.writeJsonAtomic(jsonPath, proposal);
    fs.writeFileSync(mdPath, healImprove.renderProposal(proposal) + "\n", "utf8");
    artifact = {
      dir: path.relative(root, dir),
      json: path.relative(root, jsonPath),
      markdown: path.relative(root, mdPath),
    };
  }
  if (args.json) {
    return { code: 1, out: JSON.stringify({ ...proposal, artifact }, null, 2) };
  }
  const lines = [healImprove.renderProposal(proposal)];
  lines.push(artifact
    ? `  artifact: ${artifact.dir}`
    : "  (dry-run — no artifact written)");
  return { code: 1, out: lines.join("\n") };
}

function cmdInit(root, args) {
  return healInit.initHealRepo(root, args, { loadPolicy, savePolicy, parseInterval, policyRel: POLICY_REL });
}

function help() {
  return [
    "heal — harness self-healing loop (F-076 / F-080)",
    "",
    "Usage: node scripts/heal.js <command> [flags]",
    "",
    "Commands:",
    "  status     one bounded health answer (read-only; unobserved != healthy)",
    "  sources    per-source reader, producer, artifact & signal freshness",
    "  init       seed policy & install per-repo systemd --user timers",
    "  kpi        KPI rows vs a 14-day baseline (read-only)",
    "  report     write a local KPI report under .agents/qa-runs/heal/reports/",
    "  run        one bounded pass: ingest KPIs + detect & route signals",
    "  watch      resident detect + repair loop (--once for a timer)",
    "  plan       show the selected action per open signal (no action taken)",
    "  pause      engage the kill switch",
    "  resume     release the kill switch",
    "  playbook   list|validate|show .agents/playbooks/*.md",
    "  improve    propose one eval-backed improvement; a human promotes it",
    "",
    "Auto repair executes allowlisted T0 playbook commands only. Assist prepares",
    "an isolated T1 worktree + handoff; --agent opencode|agy|auto dispatches one",
    "bounded model repair there and verifies the playbook before `verified`.",
    "T2/T3 never act; the loop never auto-lands. improve never edits code, the",
    "evaluator, thresholds, or a version; it writes a proposal and exits 1 for",
    "human approval.",
    "Flags: --json --dry-run --no-write --no-repair --refresh-sources --once --interval=5m --max-polls=N",
    "       --agent opencode|agy|auto --no-board --board-root <dir> --root <dir>",
    "       --heal-dir <dir> --since=14d --min-hhi-delta=0.5 --allow-planned-sources --unit-dir <dir>",
    "       --with-nightly --no-systemctl",
    "Exit: 0 handled/healthy, 1 needs work, 2 invalid/refused.",
  ].join("\n");
}

async function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  if (args.version) return { code: 0, out: "heal 0.3.0 (F-080)" };
  if (args.help || !args._.length) return { code: args._.length ? 0 : 2, out: help() };
  const command = args._[0];
  const root = projectRoot(args);
  try {
    switch (command) {
      case "status": return cmdStatus(root, args);
      case "sources": return cmdSources(root, args);
      case "init": return cmdInit(root, args);
      case "kpi": return cmdKpi(root, args);
      case "report": return cmdReport(root, args);
      case "run": return await cmdRun(root, args);
      case "plan": return cmdPlan(root, args);
      case "pause": return setKillSwitch(root, args, true);
      case "resume": return setKillSwitch(root, args, false);
      case "playbook": return cmdPlaybook(root, args);
      case "watch": return await cmdWatch(root, args);
      case "improve": return cmdImprove(root, args);
      default: return { code: 2, out: `unknown command: ${command}\n\n${help()}` };
    }
  } catch (e) {
    if (e.code === "EHEALPOLICY") return { code: 2, out: `heal refused: ${e.message}` };
    return { code: 2, out: `heal refused: ${e.message}` };
  }
}

if (require.main === module) {
  main().then((result) => {
    if (result.out) process.stdout.write(result.out + (result.out.endsWith("\n") ? "" : "\n"));
    process.exit(result.code);
  }).catch((e) => {
    process.stderr.write(`heal refused: ${e && e.message ? e.message : e}\n`);
    process.exit(2);
  });
}

module.exports = {
  main,
  parseArgs,
  loadPolicy,
  buildReport,
  metricsFromSamples,
  reportMarkdown,
  telemetrySamples,
  ingest,
  readSourceSignals,
  producerRefreshPlan,
  refreshProducerArtifacts,
  inspectSources,
  statusSnapshot,
  renderHealUnits,
  repoSlug,
  watchOnce,
  repairPass,
  burnFreeze,
  parseInterval,
  boardRows,
  applyBoard,
  cmdImprove,
};
