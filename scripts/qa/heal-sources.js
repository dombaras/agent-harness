#!/usr/bin/env node
"use strict";
/*
 * heal-sources — source registry, freshness evaluation, and artifact inspection
 * for the self-healing loop (F-080).
 *
 * Extracted from heal-lib.js / heal.js to keep modules focused and under the
 * 1000-line quality ceiling (P3).
 */

const fs = require("fs");
const path = require("path");
const store = require("./heal-store.js");

const IMPLEMENTED_SOURCES = ["nightly", "gate", "doctor", "drift", "ci", "uat"];
const PLANNED_SOURCES = ["session"];
const FUTURE_SKEW_MS = 5 * 60 * 1000;

const SOURCE_REGISTRY = {
  nightly: {
    implemented: true,
    reader: "nightlySignals",
    producer: "scripts/nightly.js",
    artifact: ".agents/qa-runs/nightly/latest.json",
    default_max_age_sec: 48 * 3600,
  },
  gate: {
    implemented: true,
    reader: "gateSignals",
    producer: "scripts/qa/run-gates.js",
    artifact: ".agents/qa-runs/gates/ledger.jsonl",
    default_max_age_sec: 7 * 86400,
  },
  doctor: {
    implemented: true,
    reader: "doctorSignals",
    producer: "scripts/qa/doctor-artifact.js",
    artifact: ".agents/qa-runs/doctor/latest.json",
    default_max_age_sec: 24 * 3600,
  },
  drift: {
    implemented: true,
    reader: "doctorSignals",
    producer: "scripts/qa/doctor-artifact.js",
    artifact: ".agents/qa-runs/doctor/latest.json",
    default_max_age_sec: 24 * 3600,
  },
  ci: {
    implemented: true,
    reader: "ciSignals",
    producer: "scripts/qa/ci-artifact.js",
    artifact: ".agents/qa-runs/ci/latest.json",
    default_max_age_sec: 6 * 3600,
  },
  uat: {
    implemented: true,
    reader: "uatSignals",
    producer: "scripts/qa/uat-artifact.js",
    artifact: ".agents/qa-runs/uat/latest.json",
    default_max_age_sec: 6 * 3600,
  },
  session: {
    implemented: false,
    planned: true,
    phase: "F-080 Phase F",
    reader: null,
    producer: null,
    artifact: null,
    reason: "Privacy-preserving derived session threshold reader planned",
  },
  human: {
    implemented: false,
    planned: true,
    phase: "manual",
    reader: null,
    producer: null,
    artifact: null,
    reason: "Manually filed signals",
  },
};

function isPlainObject(v) {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

/* Evaluate per-source freshness and observation health from observed artifact
 * metadata. Pure given `now`, so tests can exercise stale/future/invalid windows
 * deterministically without touching the clock or disk. */
function evaluateSourceHealth(observations, policy = {}, now = Date.now()) {
  const nowMs = typeof now === "number" ? now : Date.parse(now);
  const freshness = (policy && isPlainObject(policy.source_freshness_sec) && policy.source_freshness_sec) || {};
  const sources = [];
  const fresh_sources = [];
  const stale_sources = [];
  const unobserved_sources = [];
  const invalid_sources = [];
  let newestMs = null;

  for (const obs of Array.isArray(observations) ? observations : []) {
    if (!obs || !obs.source) continue;
    const source = obs.source;
    const reg = SOURCE_REGISTRY[source] || null;
    const max_age_sec = freshness[source] || (reg && reg.default_max_age_sec) || 24 * 3600;
    const last_artifact_at = obs.last_artifact_at || null;
    const atMs = last_artifact_at ? Date.parse(last_artifact_at) : NaN;
    let status;
    let artifact_error = obs.artifact_error || null;

    if (!reg || !reg.implemented) {
      status = "unimplemented";
    } else if (obs.artifact_exists && !obs.artifact_valid) {
      status = "invalid";
    } else if (Number.isFinite(atMs) && Number.isFinite(nowMs) && atMs > nowMs + FUTURE_SKEW_MS) {
      status = "invalid";
      artifact_error = artifact_error || "future-dated artifact";
    } else if (!obs.artifact_exists || !last_artifact_at || !Number.isFinite(atMs)) {
      status = "unobserved";
    } else if (Number.isFinite(nowMs) && (nowMs - atMs) / 1000 > max_age_sec) {
      status = "stale";
    } else {
      status = "fresh";
    }

    if (status === "fresh") fresh_sources.push(source);
    else if (status === "stale") stale_sources.push(source);
    else if (status === "unobserved") unobserved_sources.push(source);
    else if (status === "invalid") invalid_sources.push(source);

    if (status !== "invalid" && Number.isFinite(atMs) && (newestMs == null || atMs > newestMs)) {
      newestMs = atMs;
    }

    sources.push({
      source,
      implemented: !!(reg && reg.implemented),
      reader: (reg && reg.reader) || null,
      producer: (reg && reg.producer) || null,
      artifact: (reg && reg.artifact) || null,
      artifact_exists: obs.artifact_exists === true,
      artifact_valid: obs.artifact_valid === true,
      artifact_error,
      last_artifact_at,
      last_signal_at: obs.last_signal_at || null,
      max_age_sec,
      age_sec: Number.isFinite(atMs) && Number.isFinite(nowMs) ? Math.max(0, Math.round((nowMs - atMs) / 1000)) : null,
      status,
    });
  }

  return {
    sources,
    observed: fresh_sources.length > 0 || stale_sources.length > 0,
    fresh_sources,
    stale_sources,
    unobserved_sources,
    invalid_sources,
    last_observation_at: newestMs != null ? new Date(newestMs).toISOString() : null,
  };
}

function lastSignalAtFor(state, source) {
  let newestMs = null;
  for (const it of (state && Array.isArray(state.items) ? state.items : [])) {
    const match = source === "drift"
      ? it && (it.source === "drift" || it.kind === "drift")
      : it && it.source === source && (source !== "doctor" || it.kind !== "drift");
    if (!match) continue;
    const ms = Date.parse(it.last_seen || it.first_seen || "");
    if (Number.isFinite(ms) && (newestMs == null || ms > newestMs)) newestMs = ms;
  }
  return newestMs != null ? new Date(newestMs).toISOString() : null;
}

/* First timestamp string in `candidates` that Date.parse accepts, else null.
 * `nightly/latest.json`'s `stamp` is a non-ISO run id (`YYYY-MM-DDTHHMM`), so
 * "first truthy" would pick an unparseable value — first-parseable is required. */
function firstParseableTs(candidates) {
  for (const ts of candidates || []) {
    if (ts && Number.isFinite(Date.parse(ts))) return ts;
  }
  return null;
}

function inspectJsonArtifact(file, extractAt, validateDoc) {
  if (!fs.existsSync(file)) return { artifact_exists: false, artifact_valid: false, artifact_error: "missing", last_artifact_at: null };
  let doc;
  try {
    doc = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (e) {
    return { artifact_exists: true, artifact_valid: false, artifact_error: `invalid JSON: ${e.message}`, last_artifact_at: null };
  }
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) {
    return { artifact_exists: true, artifact_valid: false, artifact_error: "artifact must be a JSON object", last_artifact_at: null };
  }
  const at = extractAt(doc);
  if (!at || !Number.isFinite(Date.parse(at))) {
    return { artifact_exists: true, artifact_valid: false, artifact_error: "missing or invalid timestamp", last_artifact_at: null };
  }
  if (validateDoc) {
    const err = validateDoc(doc);
    if (err) return { artifact_exists: true, artifact_valid: false, artifact_error: err, last_artifact_at: null };
  }
  return { artifact_exists: true, artifact_valid: true, artifact_error: null, last_artifact_at: new Date(Date.parse(at)).toISOString() };
}

function inspectGateLedger(file) {
  if (!fs.existsSync(file)) return { artifact_exists: false, artifact_valid: false, artifact_error: "missing", last_artifact_at: null };
  const { events, corrupt } = store.readJsonl(file, { quarantine: false });
  if (!events.length) {
    return {
      artifact_exists: true,
      artifact_valid: false,
      artifact_error: corrupt.length ? `all ${corrupt.length} ledger line(s) corrupt` : "empty ledger",
      last_artifact_at: null,
    };
  }
  let newestMs = null;
  for (const e of events) {
    if (!e || !e.phase || !e.result) continue;
    const ms = Date.parse(e.at || e.generated_at || "");
    if (Number.isFinite(ms) && (newestMs == null || ms > newestMs)) newestMs = ms;
  }
  if (newestMs == null) {
    return { artifact_exists: true, artifact_valid: false, artifact_error: "no valid gate events with timestamp", last_artifact_at: null };
  }
  return { artifact_exists: true, artifact_valid: true, artifact_error: null, last_artifact_at: new Date(newestMs).toISOString() };
}

function runsRoot(root) {
  return path.join(store.mainCheckout(path.resolve(root)), ".agents", "qa-runs");
}

/* Inspect every configured source artifact on disk and evaluate freshness.
 * Never fabricates an observation. */
function inspectSources(root, policy, state, opts = {}) {
  const runs = runsRoot(root);
  const sources = Array.isArray(policy.sources) ? policy.sources : [];
  const observations = [];
  for (const source of sources) {
    let info;
    if (source === "nightly") {
      info = inspectJsonArtifact(
        path.join(runs, "nightly", "latest.json"),
        (doc) => firstParseableTs([doc.finishedAt, doc.startedAt, doc.generated_at, doc.at, doc.stamp])
      );
    } else if (source === "gate") {
      info = inspectGateLedger(path.join(runs, "gates", "ledger.jsonl"));
    } else if (source === "doctor" || source === "drift") {
      info = inspectJsonArtifact(
        path.join(runs, "doctor", "latest.json"),
        (doc) => doc.at || doc.generated_at || null,
        (doc) => (typeof doc.ok === "boolean" || typeof doc.drift === "number" ? null : "missing boolean ok or numeric drift")
      );
    } else if (source === "ci") {
      info = inspectJsonArtifact(
        path.join(runs, "ci", "latest.json"),
        (doc) => doc.at || doc.generated_at || null,
        (doc) => (Array.isArray(doc.runs) ? null : "missing runs array")
      );
    } else if (source === "uat") {
      info = inspectJsonArtifact(
        path.join(runs, "uat", "latest.json"),
        (doc) => doc.at || doc.generated_at || null,
        (doc) => (typeof doc.ok === "boolean" ? null : "missing boolean ok")
      );
    } else {
      info = { artifact_exists: false, artifact_valid: false, artifact_error: "no reader implemented", last_artifact_at: null };
    }
    observations.push({
      source,
      ...info,
      last_signal_at: lastSignalAtFor(state, source),
    });
  }
  return evaluateSourceHealth(observations, policy, opts.now || Date.now());
}

function nightlySignals(report, opts = {}) {
  if (!report || typeof report !== "object") return [];
  const at = report.stamp || report.generated_at || opts.at || null;
  const pointer = opts.pointer || report.reportRel || null;
  const out = [];
  const failures = Array.isArray(report.failures) ? report.failures : [];
  for (const failure of failures) {
    if (!failure) continue;
    const name = failure.flow || failure.name || failure.phase;
    if (!name) continue;
    const harness = String(failure.side || "").toLowerCase() === "harness";
    out.push({
      source: "nightly",
      environment: "nightly",
      kind: harness ? "infra" : "journey",
      title: `${name} ${failure.phase || "e2e"} failed`.slice(0, 200),
      error: failure.reason || `${name} failed`,
      test: name,
      journey: name,
      side: failure.side || null,
      verdict: harness ? "infra-block" : undefined,
      observed_at: failure.at || at,
      evidence_pointer: pointer,
    });
  }
  if (!out.length) {
    const list = Array.isArray(report.journeys) ? report.journeys : Array.isArray(report.phases) ? report.phases : [];
    for (const phase of list) {
      if (!phase || phase.ok !== false) continue;
      const name = phase.name || phase.flow || phase.phase;
      if (!name) continue;
      out.push({
        source: "nightly",
        environment: "nightly",
        kind: "journey",
        title: `${name} failed`.slice(0, 200),
        error: phase.reason || `${name} failed`,
        test: name,
        observed_at: phase.at || at,
        evidence_pointer: pointer,
      });
    }
  }
  return out;
}

/* A green nightly phase resolves earlier failures of that same phase. Only a
 * phase that actually ran and passed qualifies: a skipped phase proves nothing,
 * and the absence of a failure is not proof of green. */
function nightlyResolutions(report, opts = {}) {
  if (!report || typeof report !== "object") return [];
  const failures = Array.isArray(report.failures) ? report.failures : [];
  const green = report.verdict === "pass" || (report.ok === true && failures.length === 0);
  if (!green) return [];
  const atText =
    firstParseableTs([report.finishedAt, report.startedAt, report.generated_at, report.at, report.stamp]) ||
    opts.at ||
    null;
  const at = Date.parse(atText || "");
  if (!Number.isFinite(at) || at <= 0) return [];
  const out = [];
  for (const phase of Array.isArray(report.phases) ? report.phases : []) {
    if (!phase || typeof phase !== "object" || !phase.name) continue;
    const status = String(phase.status || (phase.ok === true ? "pass" : "")).toLowerCase();
    if (status !== "pass" && phase.ok !== true) continue;
    out.push({
      source: "nightly",
      test: phase.name,
      phase: phase.name,
      observed_at: phase.at || atText,
      at,
    });
  }
  /* An explicit absent-tier skip is positive evidence that the phase is not
   * applicable: the failure can never recur without a new nightly run. Any
   * other skip still proves nothing. */
  for (const skipped of Array.isArray(report.skipped) ? report.skipped : []) {
    if (!skipped || !skipped.name) continue;
    if (String(skipped.reason || "") !== "mobile-e2e tier not present") continue;
    out.push({
      source: "nightly",
      test: skipped.name,
      phase: skipped.name,
      observed_at: atText,
      at,
      reason: `${skipped.name} is not applicable — mobile-e2e tier not present`,
    });
  }
  return out;
}

/* A green doctor run resolves earlier doctor/drift items. `ok: true` proves the
 * readiness check; only an explicit numeric drift of 0 proves drift. A missing
 * field is not proof, so an older item is never closed on absence alone. */
function doctorResolutions(latest, opts = {}) {
  if (!latest || typeof latest !== "object") return [];
  const atText = firstParseableTs([latest.at, latest.generated_at, opts.at]) || null;
  const at = Date.parse(atText || "");
  if (!Number.isFinite(at) || at <= 0) return [];
  const out = [];
  if (latest.ok === true) {
    out.push({ source: "doctor", test: "doctor", observed_at: atText, at });
  }
  if (typeof latest.drift === "number" && latest.drift === 0) {
    out.push({ source: "doctor", test: "drift", observed_at: atText, at });
  }
  return out;
}

function latestGateEvents(events) {
  const latest = new Map();
  for (const event of Array.isArray(events) ? events : []) {
    if (!event || !event.phase) continue;
    const at = Date.parse(event.at || event.generated_at || "");
    const prev = latest.get(event.phase);
    if (!prev || !Number.isFinite(at) || at >= prev.at) latest.set(event.phase, { event, at: Number.isFinite(at) ? at : 0 });
  }
  return latest;
}

function isGateFailure(event) {
  return event.result === "fail" || event.ok === false || event.status === "fail";
}

function gateSignals(events, opts = {}) {
  const out = [];
  for (const [phase, { event }] of latestGateEvents(events)) {
    if (!isGateFailure(event)) continue;
    out.push({
      source: "gate",
      environment: event.environment || "local",
      kind: "gate",
      title: `gate ${phase} failed`.slice(0, 200),
      error: event.error || event.reason || `${phase} gate failed`,
      test: `gate:${phase}`,
      phase,
      observed_at: event.at || null,
      evidence_pointer: event.log || event.pointer || opts.pointer || null,
    });
  }
  return out;
}

/* A green event for a phase resolves earlier failures of that phase. Only a
 * timestamped pass qualifies: the absence of a failure is not proof of green. */
function gateResolutions(events) {
  const out = [];
  for (const [phase, { event, at }] of latestGateEvents(events)) {
    if (isGateFailure(event) || !Number.isFinite(at) || at <= 0) continue;
    out.push({
      source: "gate",
      test: `gate:${phase}`,
      phase,
      observed_at: event.at || event.generated_at || new Date(at).toISOString(),
      at,
    });
  }
  return out;
}

/* CI observations are produced by scripts/qa/ci-artifact.js and triaged with
 * ci-triage. One failed workflow is one item; the signature is keyed on the
 * workflow (and first failed job) rather than a run id, so a re-run of the same
 * failure updates the same item instead of filing a new one. */
function ciSignals(artifact, opts = {}) {
  if (!artifact || typeof artifact !== "object") return [];
  const at = artifact.at || artifact.generated_at || opts.at || null;
  const pointer = opts.pointer || artifact.reportRel || null;
  const rows = Array.isArray(artifact.runs) ? artifact.runs : [];
  const latest = new Map();
  for (const row of rows) {
    if (!row) continue;
    const name = row.name || "workflow";
    const atMs = Date.parse(row.updatedAt || row.createdAt || at || "") || 0;
    const prev = latest.get(name);
    if (!prev || atMs > prev.atMs) latest.set(name, { row, atMs });
  }
  const out = [];
  for (const { row } of latest.values()) {
    const verdict = String(row.verdict || "unknown");
    if (verdict !== "failed" && verdict !== "infra-block") continue;
    const infra = verdict === "infra-block";
    const jobs = Array.isArray(row.failedJobs) ? row.failedJobs.filter(Boolean) : [];
    const job = jobs[0] || null;
    const name = row.name || "workflow";
    out.push({
      source: "ci",
      environment: "ci",
      kind: infra ? "infra" : "ci",
      title: (infra ? `CI ${name} blocked (no runner)` : `CI ${name} failed${job ? `: ${job}` : ""}`).slice(0, 200),
      error: row.reason || (infra ? "no runner was provisioned" : `${name} failed`),
      test: `ci:${name}${job ? `:${job}` : ""}`,
      workflow: name,
      job,
      verdict,
      sha: row.sha || null,
      observed_at: row.updatedAt || row.createdAt || at,
      evidence_pointer: row.url || pointer,
    });
  }
  return out;
}

/* UAT observations come from scripts/qa/uat-artifact.js (a health probe or the
 * deploy state). UAT is T2 by construction: the loop may detect and escalate,
 * never auto-repair. */
function uatSignals(artifact, opts = {}) {
  if (!artifact || typeof artifact !== "object") return [];
  if (artifact.ok !== false) return [];
  const at = artifact.at || artifact.generated_at || opts.at || null;
  const deployFailed = String(artifact.deploy_status || "").toLowerCase() === "failure";
  return [
    {
      source: "uat",
      environment: "uat",
      kind: deployFailed ? "deploy" : "health",
      title: (deployFailed ? "UAT deploy failed" : `UAT health failed${artifact.status_code ? ` (HTTP ${artifact.status_code})` : ""}`).slice(0, 200),
      error: artifact.reason || (deployFailed ? "UAT deploy failed" : "UAT health check failed"),
      test: deployFailed ? "uat:deploy" : "uat:health",
      verdict: "failed",
      sha: artifact.sha || null,
      observed_at: at,
      evidence_pointer: artifact.run_url || artifact.url || opts.pointer || null,
    },
  ];
}

function doctorSignals(latest, opts = {}) {
  if (!latest || typeof latest !== "object") return [];
  const at = latest.at || latest.generated_at || opts.at || null;
  const out = [];
  if (latest.ok === false) {
    out.push({
      source: "doctor",
      environment: "local",
      kind: "doctor",
      title: "doctor readiness failed".slice(0, 200),
      error: latest.error || latest.reason || "doctor reported not ready",
      test: "doctor",
      observed_at: at,
      evidence_pointer: latest.reportRel || null,
    });
  }
  if (Number(latest.drift) > 0) {
    out.push({
      source: "doctor",
      environment: "local",
      kind: "drift",
      title: `harness drift: ${latest.drift} file(s)`.slice(0, 200),
      error: `harness-owned files differ from the manifest (${latest.drift})`,
      test: "drift",
      observed_at: at,
      evidence_pointer: latest.reportRel || null,
    });
  }
  return out;
}

function formatSourcesResult(root, policy, exists, warnings, state, args) {
  const health = inspectSources(root, policy, state);
  const planned = (Array.isArray(policy.planned_sources) ? policy.planned_sources : []).map((source) => {
    const reg = SOURCE_REGISTRY[source] || {};
    return {
      source,
      implemented: !!reg.implemented,
      planned: true,
      phase: reg.phase || null,
      reason: reg.reason || "planned",
    };
  });
  const payload = {
    schema: "heal-sources/1",
    policy_exists: exists,
    mode: policy.mode,
    observed: health.observed,
    last_observation_at: health.last_observation_at,
    configured: health.sources,
    planned,
    warnings,
    summary: {
      fresh: health.fresh_sources.length,
      stale: health.stale_sources.length,
      unobserved: health.unobserved_sources.length,
      invalid: health.invalid_sources.length,
    },
  };
  const allFresh = health.sources.length > 0 && health.fresh_sources.length === health.sources.length;
  if (args.json) return { code: allFresh ? 0 : 1, out: JSON.stringify(payload, null, 2) };
  const lines = [`heal sources — ${policy.mode} (observed: ${health.observed})`];
  for (const s of health.sources) {
    const at = s.last_artifact_at || "never";
    const sig = s.last_signal_at || "none";
    lines.push(
      `  ${s.source.padEnd(9)} ${s.status.padEnd(12)} reader=${(s.reader || "none").padEnd(15)} producer=${(s.producer || "none").padEnd(30)} artifact=${at} signal=${sig}${s.artifact_error && s.status !== "fresh" ? ` (${s.artifact_error})` : ""}`
    );
  }
  if (planned.length) {
    lines.push("  planned (not active):");
    for (const p of planned) lines.push(`    ${p.source.padEnd(9)} planned (${p.phase || "?"}) — ${p.reason}`);
  }
  return { code: allFresh ? 0 : 1, out: lines.join("\n") };
}

module.exports = {
  IMPLEMENTED_SOURCES,
  PLANNED_SOURCES,
  SOURCE_REGISTRY,
  evaluateSourceHealth,
  inspectSources,
  runsRoot,
  nightlySignals,
  nightlyResolutions,
  gateSignals,
  gateResolutions,
  doctorSignals,
  doctorResolutions,
  ciSignals,
  uatSignals,
  formatSourcesResult,
};
