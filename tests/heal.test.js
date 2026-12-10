#!/usr/bin/env node
"use strict";
/*
 * F-076 — self-healing loop, Phase 0 contract tests.
 *
 * Three truths are pinned:
 *   1. the pure decision core (templates/scripts/qa/heal-lib.js) is
 *      deterministic: same input → same tier/decision, no clock, no model;
 *   2. the KPI/HHI math is reproducible and a safety violation zeroes it;
 *   3. the store and CLI are hermetic: observe mode records samples only, never
 *      a repair item, a board row, or a product-code write.
 *
 * Offline, temp dirs only. No network, no provider store, no live CI.
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const LIB = require("../templates/scripts/qa/heal-lib.js");
const KPI = require("../templates/scripts/qa/kpi-lib.js");
const STORE = require("../templates/scripts/qa/heal-store.js");

const ROOT = path.join(__dirname, "..");
const CLI = path.join(ROOT, "templates", "scripts", "heal.js");
const NOW = Date.parse("2026-11-27T12:00:00.000Z");
const DAY = 24 * 60 * 60 * 1000;

function tempProject(policy = { mode: "observe" }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "heal-test-"));
  fs.mkdirSync(path.join(root, ".agents"), { recursive: true });
  fs.writeFileSync(
    path.join(root, ".agents", "heal.json"),
    JSON.stringify({ schema: LIB.POLICY_SCHEMA, ...policy }, null, 2)
  );
  return { root, store: path.join(root, "store"), cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}

function runCli(ctx, args) {
  return spawnSync(process.execPath, [CLI, ...args, "--root", ctx.root, "--heal-dir", ctx.store], {
    cwd: ctx.root,
    encoding: "utf8",
    env: { ...process.env, AGENT_HARNESS_HEAL_DIR: "" },
  });
}

function sample(ctx, name, value, at, source = "gate") {
  return STORE.recordSample(ctx.root, { name, value, at, source, unit: "ratio" }, { healDir: ctx.store, dedupe: false });
}

test("ci source: latest run per workflow; a green rerun suppresses the old failure", () => {
  const green = LIB.ciSignals({
    at: "2026-11-29T03:00:00.000Z",
    runs: [
      { name: "ci", verdict: "green", createdAt: "2026-11-29T02:00:00.000Z" },
      { name: "ci", verdict: "failed", failedJobs: ["test"], reason: "ran and failed: test", createdAt: "2026-11-29T01:00:00.000Z", url: "u1" },
    ],
  });
  assert.equal(green.length, 0, "a newer green run must suppress an older failure");

  const red = LIB.ciSignals({
    runs: [
      { name: "ci", verdict: "failed", failedJobs: ["test"], reason: "ran and failed: test", createdAt: "2026-11-29T01:00:00.000Z", url: "u1" },
    ],
  });
  assert.equal(red.length, 1);
  assert.equal(red[0].source, "ci");
  assert.equal(red[0].environment, "ci");
  assert.equal(red[0].kind, "ci");
  assert.match(red[0].test, /ci:ci:test/);
  assert.equal(red[0].evidence_pointer, "u1");

  const infra = LIB.ciSignals({ runs: [{ name: "ci", verdict: "infra-block", createdAt: "2026-11-29T01:00:00.000Z" }] });
  assert.equal(infra.length, 1);
  assert.equal(infra[0].kind, "infra");
});

test("gate source: a timestamped green rerun resolves the older failure", () => {
  const fail = {
    schema: "gate-event/1",
    at: "2026-11-29T01:00:00.000Z",
    phase: "pre-push",
    result: "fail",
    error: "test:docs: RESULT: 1 FAILURE(S)",
    environment: "local",
  };
  const pass = { schema: "gate-event/1", at: "2026-11-29T02:00:00.000Z", phase: "pre-push", result: "pass", environment: "local" };

  assert.equal(LIB.gateSignals([fail, pass]).length, 0, "a green rerun suppresses the older failure");
  const resolutions = LIB.gateResolutions([fail, pass]);
  assert.equal(resolutions.length, 1);
  assert.equal(resolutions[0].test, "gate:pre-push");
  assert.equal(resolutions[0].at, Date.parse(pass.at));

  assert.equal(LIB.gateResolutions([fail]).length, 0, "a failure is not a resolution");
  assert.equal(LIB.gateResolutions([pass]).length, 1);
  const untimed = LIB.gateResolutions([{ ...pass, at: undefined }]);
  assert.equal(untimed.length, 0, "absence of a timestamp is not proof of green");
});

test("nightly source: a green phase resolves its older failure; a skipped phase proves nothing", () => {
  const green = LIB.nightlyResolutions({
    verdict: "pass",
    finishedAt: "2026-12-06T18:14:39.412Z",
    phases: [
      { name: "static-unit", status: "pass" },
      { name: "device-e2e", status: "fail" },
    ],
    skipped: [{ name: "web-e2e", reason: "tier not present" }],
    failures: [],
  });
  assert.equal(green.length, 1, "only a phase that ran and passed is a resolution");
  assert.equal(green[0].source, "nightly");
  assert.equal(green[0].test, "static-unit");
  assert.equal(green[0].at, Date.parse("2026-12-06T18:14:39.412Z"));

  assert.equal(
    LIB.nightlyResolutions({ verdict: "pass", phases: [{ name: "static-unit", status: "pass" }] }).length,
    0,
    "a pass without a timestamp is not proof of green"
  );
  assert.equal(
    LIB.nightlyResolutions({ verdict: "fail", finishedAt: "2026-12-06T18:14:39.412Z", phases: [{ name: "static-unit", status: "pass" }] }).length,
    0,
    "a failed nightly run is not a resolution"
  );
  const okOnly = LIB.nightlyResolutions({
    ok: true,
    failures: [],
    finishedAt: "2026-12-06T18:14:39.412Z",
    phases: [{ name: "static-unit", ok: true }],
  });
  assert.equal(okOnly.length, 1, "a phase flagged ok is a pass even without a status string");
});

test("nightly source: an explicit absent mobile tier resolves the stale device-e2e signal", () => {
  const at = "2026-12-07T00:05:47.770Z";
  const res = LIB.nightlyResolutions({
    verdict: "pass",
    finishedAt: at,
    phases: [{ name: "static-unit", status: "pass" }],
    skipped: [
      { name: "device-e2e", reason: "mobile-e2e tier not present" },
      { name: "web-e2e", reason: "tier not present" },
    ],
    failures: [],
  });
  const device = res.find((r) => r.test === "device-e2e");
  assert.ok(device, "the explicit absent-tier skip resolves the phase");
  assert.match(device.reason, /not applicable/);
  assert.equal(device.at, Date.parse(at));
  assert.equal(res.some((r) => r.test === "web-e2e"), false, "other skips still prove nothing");
});

test("doctor source: a green run resolves readiness, and only an explicit drift=0 resolves drift", () => {
  const green = LIB.doctorResolutions({ at: "2026-12-05T20:51:23.877Z", ok: true, drift: 0 });
  assert.deepEqual(green.map((r) => r.test).sort(), ["doctor", "drift"]);
  assert.equal(green[0].source, "doctor");

  assert.deepEqual(
    LIB.doctorResolutions({ at: "2026-12-05T20:51:23.877Z", ok: true }).map((r) => r.test),
    ["doctor"],
    "a missing drift field is not proof that drift is gone"
  );
  assert.deepEqual(
    LIB.doctorResolutions({ at: "2026-12-05T20:51:23.877Z", ok: false, drift: 0 }).map((r) => r.test),
    ["drift"],
    "drift can be green even when readiness is not"
  );
  assert.deepEqual(
    LIB.doctorResolutions({ at: "2026-12-05T20:51:23.877Z", ok: true, drift: 2 }).map((r) => r.test),
    ["doctor"],
    "a nonzero drift never resolves a drift item"
  );
  assert.equal(LIB.doctorResolutions({ ok: true, drift: 0 }).length, 0, "a green run without a timestamp is not proof");
});

test("ci producer: offline runs JSON writes a bounded artifact the reader consumes", () => {
  const CI_ARTIFACT = require("../templates/scripts/qa/ci-artifact.js");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ci-artifact-test-"));
  try {
    const runsFile = path.join(root, "runs.json");
    fs.writeFileSync(
      runsFile,
      JSON.stringify([
        { databaseId: 7, name: "ci", status: "completed", conclusion: "failure", headSha: "abc123", url: "https://example.invalid/7", createdAt: "2026-11-29T01:00:00.000Z" },
        { databaseId: 8, name: "ci", status: "completed", conclusion: "success", headSha: "def456", url: "https://example.invalid/8", createdAt: "2026-11-29T02:00:00.000Z" },
      ])
    );
    const code = CI_ARTIFACT.main(["--root", root, "--runs-json", runsFile], { now: "2026-11-29T03:00:00.000Z" });
    assert.equal(code, 0);
    const artifact = JSON.parse(fs.readFileSync(path.join(root, ".agents", "qa-runs", "ci", "latest.json"), "utf8"));
    assert.equal(artifact.schema, "ci-artifact/1");
    assert.equal(artifact.source, "offline");
    assert.equal(LIB.ciSignals(artifact).length, 0, "the newer green run wins over the older failure");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("uat source: a failed health or deploy observation yields one T2-safe item", () => {
  const health = LIB.uatSignals({
    at: "2026-11-29T03:00:00.000Z",
    ok: false,
    status_code: 503,
    reason: "HTTP 503: upstream unavailable",
    deploy_status: "success",
    sha: "abc123",
    url: "https://uat.example.invalid/health",
  });
  assert.equal(health.length, 1);
  assert.equal(health[0].source, "uat");
  assert.equal(health[0].environment, "uat");
  assert.equal(health[0].kind, "health");
  assert.equal(health[0].test, "uat:health");
  assert.equal(health[0].verdict, "failed");
  assert.equal(health[0].evidence_pointer, "https://uat.example.invalid/health");

  const deploy = LIB.uatSignals({ ok: false, deploy_status: "failure", sha: "def456", run_url: "https://example.invalid/run/9" });
  assert.equal(deploy.length, 1);
  assert.equal(deploy[0].kind, "deploy");
  assert.equal(deploy[0].test, "uat:deploy");
  assert.equal(deploy[0].evidence_pointer, "https://example.invalid/run/9");

  assert.deepEqual(LIB.uatSignals({ ok: true }), [], "a green probe is not a signal");
  assert.deepEqual(LIB.uatSignals(null), []);
});

test("uat producer: deploy state writes an artifact; unconfigured writes nothing", async () => {
  const UAT_ARTIFACT = require("../templates/scripts/qa/uat-artifact.js");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "uat-artifact-test-"));
  try {
    const deployFile = path.join(root, "deploy.json");
    fs.writeFileSync(
      deployFile,
      JSON.stringify({ deploy: { status: "failure", sha: "abc123", run_url: "https://example.invalid/run/9" } })
    );
    const code = await UAT_ARTIFACT.main(["--root", root, "--deploy-json", deployFile], { now: "2026-11-29T03:00:00.000Z" });
    assert.equal(code, 0);
    const artifact = JSON.parse(fs.readFileSync(path.join(root, ".agents", "qa-runs", "uat", "latest.json"), "utf8"));
    assert.equal(artifact.schema, "uat-artifact/1");
    assert.equal(artifact.deploy_status, "failure");
    assert.equal(LIB.uatSignals(artifact).length, 1);

    const emptyRoot = fs.mkdtempSync(path.join(os.tmpdir(), "uat-artifact-empty-"));
    try {
      const emptyCode = await UAT_ARTIFACT.main(["--root", emptyRoot], { now: "2026-11-29T03:00:00.000Z" });
      assert.equal(emptyCode, 0);
      assert.equal(fs.existsSync(path.join(emptyRoot, ".agents", "qa-runs", "uat", "latest.json")), false);
    } finally {
      fs.rmSync(emptyRoot, { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("policy validation: defaults merge, unknown enums refuse, auto_merge ⊆ auto_tiers", () => {
  const p = LIB.validatePolicy({ mode: "assist" });
  assert.equal(p.mode, "assist");
  assert.deepEqual(p.risk.auto_tiers, ["T0"]);
  assert.equal(p.landing.require_ci, true);
  assert.deepEqual(p.sources, LIB.IMPLEMENTED_SOURCES);

  assert.throws(() => LIB.validatePolicy({ mode: "yolo" }), /mode must be one of/);
  assert.throws(() => LIB.validatePolicy({ sources: ["session"] }), /unimplemented source "session"/);
  const warnings = [];
  const plannedOk = LIB.validatePolicy({ sources: ["gate", "session"] }, { allowPlannedSources: true, warnings });
  assert.deepEqual(plannedOk.sources, ["gate", "session"]);
  assert.equal(warnings.length, 1);
  assert.throws(() => LIB.validatePolicy({ landing: { auto_merge_tiers: ["T1"] } }), /subset of risk\.auto_tiers/);
  assert.throws(() => LIB.validatePolicy({ telemetry: { publish: "git", opt_in: false } }), /opt_in/);
  assert.throws(() => LIB.validatePolicy({ telemetry: { include_paths: true } }), /include_paths/);
  assert.throws(() => LIB.validatePolicy({ error_budget: { burn_rate_freeze: 0.5 } }), /burn_rate_freeze/);
});

test("risk tiers are deterministic and ordered by danger", () => {
  const p = LIB.DEFAULT_POLICY;
  assert.equal(LIB.riskTier({ class: "security", source: "gate" }, p), "T3");
  assert.equal(LIB.riskTier({ class: "product", source: "ci", files: ["auth/token.js"] }, p), "T3");
  assert.equal(LIB.riskTier({ class: "product", source: "ci", files: [".agents/heal.json"] }, p), "T3");
  assert.equal(LIB.riskTier({ class: "product", source: "gate", files: ["scripts/qa/check-qa-plan.js"] }, p), "T3");
  assert.equal(LIB.riskTier({ class: "product", source: "ci", files: ["src/a.js"], test_covered: true }, p), "T1");
  assert.equal(LIB.riskTier({ class: "product", source: "ci", files: Array.from({ length: 6 }, (_, i) => `src/${i}.js`) }, p), "T2");
  assert.equal(LIB.riskTier({ class: "product", source: "ci", files: ["src/a.js"], new_dependency: true }, p), "T2");
  assert.equal(LIB.riskTier({ class: "infra", source: "ci", action: "rerun" }, p), "T0");
  assert.equal(LIB.riskTier({ class: "infra", source: "drift", kind: "drift" }, p), "T0");
  const inputs = { class: "product", source: "ci", files: ["src/a.js"], test_covered: true };
  assert.equal(LIB.riskTier(inputs, p), LIB.riskTier({ ...inputs }, p));
});

test("eligibility refuses observe/kill/tier/budget and allows a promoted T0 only", () => {
  const item = { signature: "s1", tier: "T0", cost_usd: 0 };
  const auto = LIB.validatePolicy({ mode: "auto" });
  assert.equal(LIB.eligible(item, LIB.validatePolicy({ mode: "observe" }), { items: [] }, NOW).ok, false);
  assert.equal(LIB.eligible(item, { ...auto, kill_switch: true }, { items: [] }, NOW).ok, false);
  assert.equal(LIB.eligible({ ...item, tier: "T2" }, auto, { items: [] }, NOW).ok, false);
  assert.equal(LIB.eligible(item, auto, { items: [] }, NOW).ok, true);

  const started = { started_at: new Date(NOW - DAY / 2).toISOString() };
  const two = { items: [{ signature: "s1", state: "closed", attempts: [started, started] }] };
  assert.equal(LIB.eligible(item, auto, two, NOW).ok, false);
  const cooldown = { items: [{ signature: "s1", state: "closed", attempts: [{ started_at: new Date(NOW - 60 * 1000).toISOString() }] }] };
  assert.match(LIB.eligible(item, auto, cooldown, NOW).reason, /cooldown/);
  assert.equal(LIB.eligible(item, auto, { items: [], red_main: true }, NOW).ok, false);
  assert.equal(LIB.eligible(item, auto, { items: [], error_budget_frozen: true }, NOW).ok, false);
});

test("state machine is total and rejects unknown/illegal transitions", () => {
  assert.equal(LIB.transition("detected", "classified"), "classified");
  assert.equal(LIB.transition("observing", "closed"), "closed");
  assert.equal(LIB.transition("reverted", "reopened"), "reopened");
  assert.throws(() => LIB.transition("detected", "landed"), /illegal transition/);
  assert.throws(() => LIB.transition("nope", "classified"), /unknown state/);
  assert.throws(() => LIB.transition("detected", "nope"), /unknown next state/);
});

test("KPI math: burn, pass^k, HHI safety gate, top driver", () => {
  assert.equal(KPI.ratio(1, 0), null);
  assert.equal(KPI.burnRate(0.2, 0.1), 2);
  assert.equal(KPI.burnRate(0.1, 0), Infinity);
  assert.equal(KPI.passK([[true, true, true], [true, false, true], [true, true]], 3), 1 / 3);
  assert.ok(Math.abs(KPI.normalizeSubscore(0.9, { baseline: 0.8, target: 0.95, direction: "up" }) - 2 / 3) < 1e-12);

  const report = KPI.summarize(
    { gate_pass_rate: 0.9, mttr_min: 20 },
    { gate_pass_rate: 0.8, mttr_min: 40 },
    { windowDays: 14 }
  );
  assert.equal(report.top_driver.id, "gate_pass_rate");
  assert.ok(report.hhi > 0 && report.hhi <= 100);
  assert.equal(KPI.summarize({ gate_pass_rate: 0.5 }, {}, { safetyViolation: true }).hhi, 0);
});

test("store: item dedupe, corrupt-line quarantine, redaction, retention", () => {
  const ctx = tempProject();
  try {
    const item = LIB.normalizeSignal({ source: "gate", environment: "local", test: "quick", error: "boom" }, { now: NOW });
    const first = STORE.recordItem(ctx.root, item, { healDir: ctx.store, now: NOW });
    assert.equal(first.created, true);
    const second = STORE.recordItem(ctx.root, item, { healDir: ctx.store, now: NOW + 1000 });
    assert.equal(second.created, false);
    assert.equal(second.item.occurrences, 2);
    const state = STORE.readState(ctx.root, { healDir: ctx.store });
    assert.equal(state.items.length, 1);
    assert.equal(state.items[0].occurrences, 2);

    fs.appendFileSync(STORE.storePaths(ctx.root, { healDir: ctx.store }).ledger, "{not json}\n");
    const read = STORE.readJsonl(STORE.storePaths(ctx.root, { healDir: ctx.store }).ledger, {
      corruptPath: STORE.storePaths(ctx.root, { healDir: ctx.store }).corrupt,
    });
    assert.equal(read.corrupt.length, 1);
    assert.ok(fs.existsSync(STORE.storePaths(ctx.root, { healDir: ctx.store }).corrupt));

    const redacted = STORE.redact("token ghp_aaaaaaaaaaaaaaaaaaaaaaaa and /home/me/secret.js x@y.com");
    assert.ok(!redacted.includes("ghp_aaaaaaaaaaaaaaaaaaaaaaaa"));
    assert.match(redacted, /\[REDACTED|\[redacted-token\]/);
    assert.match(redacted, /\[redacted-path\]/);
    assert.match(redacted, /\[redacted-email\]/);

    const old = STORE.recordSample(ctx.root, { name: "gate_pass_rate", value: 1, source: "gate", at: new Date(NOW - 100 * DAY).toISOString() }, { healDir: ctx.store, dedupe: false });
    assert.ok(old);
    const pruned = STORE.prune(ctx.root, { retention: { days: 90, keep_reports: 0 } }, { healDir: ctx.store, now: NOW });
    assert.equal(pruned.dropped_events, 1);
  } finally {
    ctx.cleanup();
  }
});

test("observe mode records samples only; report computes HHI + top driver", () => {
  const ctx = tempProject();
  try {
    // The CLI reads the wall clock, so anchor the samples to real time (not a
    // fixed NOW): a fixed date ages out of the 2×window baseline once 28 days
    // pass (the report then has no baseline and HHI is unobserved).
    const now = Date.now();
    const at = (days) => new Date(now - days * DAY).toISOString();
    fs.mkdirSync(path.join(ctx.root, ".agents", "qa-runs", "nightly"), { recursive: true });
    fs.writeFileSync(
      path.join(ctx.root, ".agents", "qa-runs", "nightly", "latest.json"),
      JSON.stringify({ stamp: at(0.01), ok: true })
    );
    sample(ctx, "gate_pass_rate", 0.8, at(15));
    sample(ctx, "gate_pass_rate", 0.9, at(0.01));
    sample(ctx, "drift_count", 1, at(15), "doctor");
    sample(ctx, "drift_count", 0, at(0.01), "doctor");

    const run = runCli(ctx, ["run", "--json"]);
    assert.equal(run.status, 0, run.stderr);
    const runOut = JSON.parse(run.stdout);
    assert.equal(runOut.mode, "observe");
    assert.ok(runOut.samples_written >= 1);
    assert.equal(runOut.items_open, 0);
    assert.ok(!fs.existsSync(path.join(ctx.root, "BACKLOG.md")));

    const report = runCli(ctx, ["report", "--json", "--no-write"]);
    assert.equal(report.status, 0, report.stderr);
    const out = JSON.parse(report.stdout);
    assert.ok(out.hhi > 0, JSON.stringify(out.subscores));
    assert.equal(out.top_driver.id, "gate_pass_rate");
    assert.equal(out.items.total, 0);
  } finally {
    ctx.cleanup();
  }
});

test("pause/resume write the kill switch; status reflects it; watch runs once; improve refuses without samples", () => {
  const ctx = tempProject();
  try {
    const pause = runCli(ctx, ["pause"]);
    assert.equal(pause.status, 0, pause.stderr);
    const policy = JSON.parse(fs.readFileSync(path.join(ctx.root, ".agents", "heal.json"), "utf8"));
    assert.equal(policy.kill_switch, true);
    const status = runCli(ctx, ["status", "--json"]);
    const out = JSON.parse(status.stdout);
    assert.equal(out.kill_switch, true);
    assert.match(out.line, /KILL SWITCH/);
    assert.equal(runCli(ctx, ["resume"]).status, 0);
    assert.equal(JSON.parse(fs.readFileSync(path.join(ctx.root, ".agents", "heal.json"), "utf8")).kill_switch, false);

    const watch = runCli(ctx, ["watch", "--once", "--no-board"]);
    assert.equal(watch.status, 0, watch.stdout);
    const noSamples = runCli(ctx, ["improve", "--no-telemetry"]);
    assert.equal(noSamples.status, 2);
    assert.match(noSamples.stdout, /no KPI samples in the window/);
    assert.equal(runCli(ctx, ["nope"]).status, 2);
  } finally {
    ctx.cleanup();
  }
});

test("improve proposes one eval-backed candidate, writes an artifact, and never promotes", () => {
  const ctx = tempProject();
  try {
    const now = Date.now();
    const at = (days) => new Date(now - days * DAY).toISOString();
    sample(ctx, "gate_pass_rate", 0.8, at(15));
    sample(ctx, "gate_pass_rate", 0.9, at(0.01));
    sample(ctx, "drift_count", 1, at(15), "doctor");
    sample(ctx, "drift_count", 0, at(0.01), "doctor");

    const run = runCli(ctx, ["improve", "--json", "--no-telemetry"]);
    assert.equal(run.status, 1, run.stderr + run.stdout);
    const out = JSON.parse(run.stdout);
    assert.equal(out.schema, "heal-improve/1");
    assert.equal(out.status, "proposed");
    assert.equal(out.candidate.kpi, "gate_pass_rate");
    assert.equal(out.evidence.value, 0.9);
    assert.equal(out.evidence.target, 0.95);
    assert.equal(out.expected.kpi_to, 0.95);
    assert.ok(out.expected.hhi_delta > 0, JSON.stringify(out.expected));
    assert.equal(out.expected.improve, true);
    assert.equal(out.approval.required, true);
    assert.equal(out.approval.auto_promote, false);
    assert.equal(out.guardrails.edits_code, false);
    assert.equal(out.guardrails.may_promote, false);
    assert.equal(out.eval.capability.k, 3);
    assert.ok(out.artifact && out.artifact.json, JSON.stringify(out.artifact));
    assert.ok(fs.existsSync(path.join(ctx.root, out.artifact.json)));
    assert.ok(fs.existsSync(path.join(ctx.root, out.artifact.markdown)));

    const dry = runCli(ctx, ["improve", "--json", "--dry-run", "--no-telemetry"]);
    assert.equal(dry.status, 1, dry.stderr + dry.stdout);
    const dryOut = JSON.parse(dry.stdout);
    assert.equal(dryOut.artifact, null);

    const bar = runCli(ctx, ["improve", "--json", "--dry-run", "--no-telemetry", "--min-hhi-delta=999"]);
    assert.equal(bar.status, 1, bar.stderr + bar.stdout);
    assert.equal(JSON.parse(bar.stdout).expected.improve, false);

    assert.equal(runCli(ctx, ["improve", "--min-hhi-delta=not-a-number"]).status, 2);
  } finally {
    ctx.cleanup();
  }
});

test("heal board: a resolved item archives its open marker row and nothing else", () => {
  const item = {
    id: "heal-gate-abcdef12",
    source: "gate",
    sig8: "abcdef12",
    test: "gate:pre-push",
    state: "closed",
    outcome: { kind: "resolved", resolved_at: "2026-12-06T18:14:39.412Z" },
  };
  const row = { id: "F-900", section: "open", task: "[heal:gate:abcdef12] [gate] gate pre-push failed (product/T1)" };

  const decision = LIB.buildBoardResolveAction(item, [row]);
  assert.equal(decision.action, "archive");
  assert.equal(decision.id, "F-900");
  assert.match(decision.reason, /resolved: gate:pre-push passed at 2026-12-06T18:14:39.412Z/);

  assert.equal(LIB.buildBoardResolveAction({ ...item, state: "classified" }, [row]).action, "none", "a classified item is still open");
  assert.equal(LIB.buildBoardResolveAction({ ...item, outcome: { kind: "failed" } }, [row]).action, "none", "only a resolved outcome archives");
  assert.equal(LIB.buildBoardResolveAction(item, []).action, "none", "no row means no-op");
  assert.equal(LIB.buildBoardResolveAction(item, [{ ...row, section: "archive" }]).action, "none", "an archived row is already closed");
});

function seedNightly(ctx, failures, at = NOW) {
  const dir = path.join(ctx.root, ".agents", "qa-runs", "nightly");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, "latest.json"),
    JSON.stringify({ stamp: new Date(at).toISOString(), failures })
  );
}

function seedGates(ctx, events) {
  const dir = path.join(ctx.root, ".agents", "qa-runs", "gates");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "ledger.jsonl"), events.map((e) => JSON.stringify(e)).join("\n") + "\n");
}

test("watch detects nightly/gate once, dedupes, and routes a bounded repro", () => {
  const ctx = tempProject();
  try {
    seedNightly(ctx, [{ flow: "checkout", phase: "e2e", reason: "cart total wrong" }]);
    seedGates(ctx, [
      { at: new Date(NOW - 2000).toISOString(), phase: "quick", result: "fail", error: "lint failed" },
      { at: new Date(NOW - 1000).toISOString(), phase: "quick", result: "pass" },
      { at: new Date(NOW - 1000).toISOString(), phase: "api", result: "fail", error: "route 500" },
    ]);

    const first = runCli(ctx, ["watch", "--once", "--json", "--no-board"]);
    assert.equal(first.status, 1, first.stderr);
    const summary = JSON.parse(first.stdout);
    assert.equal(summary.signals, 2, first.stdout);
    assert.equal(summary.created, 2);
    const items = summary.events[0].items;
    assert.ok(items.every((i) => i.state === "classified"));
    assert.ok(items.every((i) => /reproduce first/.test(i.repro)));
    assert.ok(items.some((i) => i.source === "nightly"));
    assert.ok(items.some((i) => i.test === "gate:api"));
    assert.equal(items.some((i) => i.test === "gate:quick"), false, "the later green quick run wins");

    const second = runCli(ctx, ["watch", "--once", "--json", "--no-board"]);
    assert.equal(second.status, 1);
    assert.equal(JSON.parse(second.stdout).created, 0);
    const state = STORE.readState(ctx.root, { healDir: ctx.store });
    assert.equal(state.items.length, 2);
    assert.ok(state.items.every((i) => i.occurrences === 2));
  } finally {
    ctx.cleanup();
  }
});

test("watch files exactly one board row per signature and links on repeat", () => {
  const ctx = tempProject();
  try {
    fs.copyFileSync(path.join(ROOT, "templates", "BACKLOG.md"), path.join(ctx.root, "BACKLOG.md"));
    seedNightly(ctx, [{ flow: "checkout", phase: "e2e", reason: "cart total wrong" }]);
    const first = runCli(ctx, ["watch", "--once", "--json"]);
    assert.equal(first.status, 1, first.stderr);
    const board1 = JSON.parse(first.stdout).events[0].board;
    assert.equal(board1.length, 1, JSON.stringify(board1));
    assert.equal(board1[0].action, "add");
    assert.equal(board1[0].ok, true, JSON.stringify(board1));
    const marker = "[heal:nightly:";
    const boardFile = path.join(ctx.root, "BACKLOG.md");
    assert.equal(fs.readFileSync(boardFile, "utf8").split(marker).length - 1, 1);

    const second = runCli(ctx, ["watch", "--once", "--json"]);
    assert.equal(second.status, 1);
    assert.equal(JSON.parse(second.stdout).events[0].board[0].action, "link");
    assert.equal(fs.readFileSync(boardFile, "utf8").split(marker).length - 1, 1, "no duplicate row");
  } finally {
    ctx.cleanup();
  }
});

test("watch refuses under the kill switch and records nothing", () => {
  const ctx = tempProject();
  try {
    assert.equal(runCli(ctx, ["pause"]).status, 0);
    seedNightly(ctx, [{ flow: "checkout", phase: "e2e", reason: "boom" }]);
    const res = runCli(ctx, ["watch", "--once"]);
    assert.equal(res.status, 2);
    assert.match(res.stdout, /kill switch/);
    assert.equal(STORE.readState(ctx.root, { healDir: ctx.store }).items.length, 0);
  } finally {
    ctx.cleanup();
  }
});

test("watch tolerates missing or malformed source artifacts", () => {
  const ctx = tempProject();
  try {
    const nightly = path.join(ctx.root, ".agents", "qa-runs", "nightly");
    fs.mkdirSync(nightly, { recursive: true });
    fs.writeFileSync(path.join(nightly, "latest.json"), "{nope");
    const gates = path.join(ctx.root, ".agents", "qa-runs", "gates");
    fs.mkdirSync(gates, { recursive: true });
    fs.writeFileSync(path.join(gates, "ledger.jsonl"), "{not json}\n");
    const res = runCli(ctx, ["watch", "--once", "--json", "--no-board"]);
    assert.equal(res.status, 0, res.stderr);
    assert.equal(JSON.parse(res.stdout).signals, 0);
  } finally {
    ctx.cleanup();
  }
});

test("missing policy means off; invalid policy refuses with exit 2", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "heal-off-"));
  try {
    const status = spawnSync(process.execPath, [CLI, "status", "--root", root, "--heal-dir", path.join(root, "s"), "--json"], { encoding: "utf8" });
    assert.equal(status.status, 0, status.stderr);
    assert.equal(JSON.parse(status.stdout).mode, "off");

    fs.mkdirSync(path.join(root, ".agents"), { recursive: true });
    fs.writeFileSync(path.join(root, ".agents", "heal.json"), "{nope");
    const bad = spawnSync(process.execPath, [CLI, "status", "--root", root, "--heal-dir", path.join(root, "s")], { encoding: "utf8" });
    assert.equal(bad.status, 2);
    assert.match(bad.stdout, /refused/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("status is unobserved before producers run and stale/invalid when artifacts expire or corrupt (F-080)", () => {
  const ctx = tempProject({ mode: "observe", sources: ["gate", "doctor"] });
  try {
    const unobs = runCli(ctx, ["status", "--json"]);
    assert.equal(unobs.status, 1);
    const unobsJson = JSON.parse(unobs.stdout);
    assert.equal(unobsJson.observed, false);
    assert.equal(unobsJson.healthy, false);
    assert.equal(unobsJson.health_state, "unobserved");
    assert.match(unobsJson.line, /unobserved/);

    // Pure evaluateSourceHealth checks stale and future-dated artifacts deterministically.
    const freshGate = {
      source: "gate",
      artifact_exists: true,
      artifact_valid: true,
      last_artifact_at: new Date(NOW - 60 * 1000).toISOString(),
      last_signal_at: null,
    };
    const staleDoctor = {
      source: "doctor",
      artifact_exists: true,
      artifact_valid: true,
      last_artifact_at: new Date(NOW - 48 * 3600 * 1000).toISOString(),
      last_signal_at: null,
    };
    const shStale = LIB.evaluateSourceHealth([freshGate, staleDoctor], LIB.DEFAULT_POLICY, NOW);
    assert.deepEqual(shStale.stale_sources, ["doctor"]);
    const sumStale = LIB.statusSummary({ items: [] }, LIB.DEFAULT_POLICY, { sourceHealth: shStale, at: new Date(NOW).toISOString() });
    assert.equal(sumStale.healthy, false);
    assert.equal(sumStale.health_state, "stale");
    assert.match(LIB.statusLine(sumStale), /stale \(doctor\)/);

    const futureGate = {
      source: "gate",
      artifact_exists: true,
      artifact_valid: true,
      last_artifact_at: new Date(NOW + 2 * 3600 * 1000).toISOString(),
      last_signal_at: null,
    };
    const shFuture = LIB.evaluateSourceHealth([futureGate], LIB.DEFAULT_POLICY, NOW);
    assert.deepEqual(shFuture.invalid_sources, ["gate"]);
    assert.equal(shFuture.sources[0].artifact_error, "future-dated artifact");
    const sumFuture = LIB.statusSummary({ items: [] }, LIB.DEFAULT_POLICY, { sourceHealth: shFuture, at: new Date(NOW).toISOString() });
    assert.equal(sumFuture.healthy, false);
    assert.equal(sumFuture.health_state, "invalid");

    // Malformed doctor artifact on disk -> invalid/unobserved, never healthy.
    fs.mkdirSync(path.join(ctx.root, ".agents", "qa-runs", "doctor"), { recursive: true });
    fs.writeFileSync(path.join(ctx.root, ".agents", "qa-runs", "doctor", "latest.json"), "{broken");
    const malformed = runCli(ctx, ["status", "--json"]);
    assert.equal(malformed.status, 1);
    const malJson = JSON.parse(malformed.stdout);
    assert.equal(malJson.healthy, false);
    assert.equal(malJson.observed, false);
    assert.deepEqual(malJson.invalid_sources, ["doctor"]);
  } finally {
    ctx.cleanup();
  }
});

test("status names the real block reason, not the risk rationale (F-120)", () => {
  const base = { ...LIB.DEFAULT_POLICY, risk: { ...LIB.DEFAULT_POLICY.risk, auto_tiers: ["T0"] } };
  const sh = {
    observed: true,
    fresh_sources: ["nightly"],
    stale_sources: [],
    unobserved_sources: [],
    invalid_sources: [],
    last_observation_at: new Date(NOW).toISOString(),
  };
  const detected = {
    id: "heal-nightly-abc12345",
    title: "device-e2e device-e2e failed",
    source: "nightly",
    state: "classified",
    tier: "T2",
    class: "product",
    risk_reason: "no high-risk path touched",
    last_seen: new Date(NOW).toISOString(),
  };

  const observe = LIB.statusSummary(
    { items: [detected] },
    { ...base, mode: "observe" },
    { sourceHealth: sh, at: new Date(NOW).toISOString() },
  );
  assert.equal(observe.blocked, 1);
  assert.doesNotMatch(observe.blocked_items[0].reason, /no high-risk path touched/);
  assert.match(observe.blocked_items[0].reason, /observe mode/);

  const auto = LIB.statusSummary(
    { items: [detected] },
    { ...base, mode: "auto" },
    { sourceHealth: sh, at: new Date(NOW).toISOString() },
  );
  assert.equal(auto.blocked_items[0].reason, "tier T2 is not in risk.auto_tiers");

  const escalated = {
    ...detected,
    id: "heal-gate-def67890",
    state: "escalated",
    tier: "T1",
    outcome: { kind: "escalated", reason: "attempt budget exhausted" },
  };
  const esc = LIB.statusSummary(
    { items: [escalated] },
    { ...base, mode: "auto" },
    { sourceHealth: sh, at: new Date(NOW).toISOString() },
  );
  assert.equal(esc.blocked_items[0].reason, "attempt budget exhausted");
});

test("heal run closes older nightly/doctor items on a green observation, and resolves an explicitly absent mobile tier", () => {
  const ctx = tempProject({ mode: "observe", sources: ["nightly", "doctor", "drift"] });
  try {
    const seen = new Date(NOW).toISOString();
    const runAt = new Date(NOW + 3600 * 1000).toISOString();
    for (const signal of [
      { source: "nightly", environment: "nightly", test: "static-unit", error: "boom" },
      { source: "nightly", environment: "nightly", test: "device-e2e", error: "boom" },
      { source: "nightly", environment: "nightly", test: "web-e2e", error: "boom" },
      { source: "doctor", environment: "local", test: "doctor", error: "not ready" },
      { source: "doctor", environment: "local", test: "drift", error: "1 drifted file" },
    ]) {
      STORE.recordItem(ctx.root, LIB.normalizeSignal(signal, { now: NOW }), { healDir: ctx.store, now: NOW });
    }
    const runs = path.join(ctx.root, ".agents", "qa-runs");
    fs.mkdirSync(path.join(runs, "nightly"), { recursive: true });
    fs.mkdirSync(path.join(runs, "doctor"), { recursive: true });
    fs.writeFileSync(
      path.join(runs, "nightly", "latest.json"),
      JSON.stringify({
        schema: "nightly/1",
        verdict: "pass",
        finishedAt: runAt,
        phases: [{ name: "static-unit", status: "pass" }],
        skipped: [
          { name: "device-e2e", reason: "mobile-e2e tier not present" },
          { name: "web-e2e", reason: "tier not present" },
        ],
        failures: [],
      })
    );
    fs.writeFileSync(
      path.join(runs, "doctor", "latest.json"),
      JSON.stringify({ schema: "doctor-latest/1", at: runAt, ok: true, drift: 0, failures: 0 })
    );

    const run = runCli(ctx, ["run", "--json", "--no-repair"]);
    assert.equal(run.status, 0, run.stderr || run.stdout);
    const out = JSON.parse(run.stdout);
    assert.equal(out.signals_detected, 0, "a green artifact must not synthesize a failure");
    assert.equal(out.signals_resolved, 4, "the green nightly phase + explicit absent tier + doctor + drift close their older items");

    const state = STORE.readState(ctx.root, { healDir: ctx.store });
    const byTest = new Map(state.items.map((item) => [item.test, item]));
    assert.equal(byTest.get("static-unit").state, "closed");
    assert.equal(byTest.get("doctor").state, "closed");
    assert.equal(byTest.get("drift").state, "closed");
    assert.equal(byTest.get("device-e2e").state, "closed", "an explicit absent-tier skip is not applicable, not green-by-absence");
    assert.match(byTest.get("device-e2e").outcome.reason, /not applicable/);
    assert.notEqual(byTest.get("web-e2e").state, "closed", "a generic skipped phase is still not proof of green");
    assert.ok(state.items.filter((i) => i.state === "closed").every((i) => i.outcome && i.outcome.kind === "resolved"));
    assert.ok(seen < runAt);
  } finally {
    ctx.cleanup();
  }
});

test("heal sources lists implemented readers/producers/timestamps and orient surfaces unobserved", () => {
  const ctx = tempProject({ mode: "observe" });
  try {
    const srcRes = runCli(ctx, ["sources", "--json"]);
    assert.equal(srcRes.status, 1);
    const src = JSON.parse(srcRes.stdout);
    assert.equal(src.schema, "heal-sources/1");
    assert.deepEqual(src.configured.map((s) => s.source), ["nightly", "gate", "doctor", "drift", "ci", "uat"]);
    assert.ok(src.configured.every((s) => s.implemented && s.reader && s.producer));
    assert.deepEqual(src.planned.map((p) => p.source), ["session"]);

    const orient = require("../templates/scripts/orient.js");
    const o = orient.collectOrient({ root: ctx.root, git: () => null });
    assert.ok(o.heal);
    assert.equal(o.heal.observed, false);
    assert.equal(o.heal.healthy, false);
    assert.match(o.heal.line, /unobserved/);
    assert.match(orient.printHuman(o), /heal:\s+heal observe · unobserved/);
    assert.match(orient.printBrief(o), /heal\s+heal observe · unobserved/);
  } finally {
    ctx.cleanup();
  }
});

test("F-109: producer refresh is due only for a missing/stale enabled source, and a failed producer never fakes an artifact", () => {
  const HEAL = require("../templates/scripts/heal.js");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "heal-producer-"));
  const policy = { sources: ["ci", "uat"], source_freshness_sec: { ci: 3600, uat: 3600 } };
  assert.deepEqual(HEAL.producerRefreshPlan(root, policy, NOW).map((p) => p.source).sort(), ["ci", "uat"]);

  const ciDir = path.join(root, ".agents", "qa-runs", "ci");
  fs.mkdirSync(ciDir, { recursive: true });
  fs.writeFileSync(path.join(ciDir, "latest.json"), "{}");
  const plan = HEAL.producerRefreshPlan(root, policy, Date.now());
  assert.deepEqual(plan.map((p) => p.source), ["uat"], "a fresh ci artifact is not refreshed again");

  const script = path.join(root, "scripts", "qa", "ci-artifact.js");
  fs.mkdirSync(path.dirname(script), { recursive: true });
  fs.writeFileSync(script, 'require("fs").writeFileSync(require("path").join(__dirname,"..","..",".agents","qa-runs","ci","latest.json"),"{}")\n');
  fs.rmSync(path.join(ciDir, "latest.json"));
  const results = HEAL.refreshProducerArtifacts(root, { sources: ["ci"] }, { now: Date.now() });
  assert.deepEqual(results, [{ source: "ci", ok: true, exit: 0, reason: null }]);
  assert.ok(fs.existsSync(path.join(ciDir, "latest.json")));

  fs.rmSync(script);
  fs.rmSync(path.join(ciDir, "latest.json"));
  assert.deepEqual(HEAL.refreshProducerArtifacts(root, { sources: ["ci"] }, { now: Date.now() }), [
    { source: "ci", ok: false, reason: "producer-missing" },
  ]);
});
