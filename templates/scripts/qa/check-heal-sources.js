#!/usr/bin/env node
"use strict";
/*
 * test:sources — verify every declared self-healing source has a real reader,
 * a real producer on disk, and a working contract smoke check (F-080 Phase D).
 *
 * Prevents policy-vs-implementation drift: a default or project policy must
 * never list a silent no-op source.
 *
 * Usage:
 *   node scripts/qa/check-heal-sources.js [--root <dir>] [--json]
 */

const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");
const healLib = require("./heal-lib.js");

const CONTRACT_FIXTURES = {
  nightly: () => ({
    stamp: "2026-11-29T00:00:00.000Z",
    failures: [{ flow: "smoke", phase: "e2e", reason: "contract check" }],
  }),
  gate: () => [
    { at: "2026-11-29T00:00:00.000Z", phase: "quick", result: "fail", error: "contract check" },
  ],
  doctor: () => ({
    at: "2026-11-29T00:00:00.000Z",
    ok: false,
    drift: 0,
    error: "contract check",
  }),
  drift: () => ({
    at: "2026-11-29T00:00:00.000Z",
    ok: true,
    drift: 1,
  }),
  ci: () => ({
    at: "2026-11-29T00:00:00.000Z",
    runs: [
      {
        id: 1,
        name: "ci",
        verdict: "failed",
        reason: "contract check",
        failedJobs: ["test"],
        url: "https://example.invalid/run/1",
      },
    ],
  }),
  uat: () => ({
    at: "2026-11-29T00:00:00.000Z",
    ok: false,
    status_code: 503,
    reason: "contract check",
    deploy_status: "success",
    sha: "0000000000000000000000000000000000000000",
    url: "https://example.invalid/health",
  }),
};

function parseArgs(argv) {
  const out = { root: null, json: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--json") out.json = true;
    else if (a === "--root") out.root = argv[++i];
    else if (a.startsWith("--root=")) out.root = a.slice(7);
  }
  return out;
}

function resolveProducer(root, rel) {
  if (!rel) return null;
  const direct = path.join(root, rel);
  if (fs.existsSync(direct)) return direct;
  const tmpl = path.join(root, "templates", rel);
  if (fs.existsSync(tmpl)) return tmpl;
  return null;
}

function checkPolicyFile(root, policyPath, label) {
  const failures = [];
  const checked = [];
  let doc;
  try {
    doc = JSON.parse(fs.readFileSync(policyPath, "utf8"));
  } catch (e) {
    return { label, policyPath, failures: [`${label}: invalid JSON (${e.message})`], checked };
  }
  let policy;
  try {
    policy = healLib.validatePolicy(doc);
  } catch (e) {
    return { label, policyPath, failures: [`${label}: ${e.message}`], checked };
  }
  for (const source of policy.sources || []) {
    const reg = healLib.SOURCE_REGISTRY[source];
    if (!reg || !reg.implemented) {
      failures.push(`${label}: source "${source}" has no implemented reader/producer`);
      continue;
    }
    const readerFn = healLib[reg.reader];
    if (typeof readerFn !== "function") {
      failures.push(`${label}: source "${source}" reader healLib.${reg.reader} is not a function`);
      continue;
    }
    const producerPath = resolveProducer(root, reg.producer);
    if (!producerPath) {
      failures.push(`${label}: source "${source}" producer missing on disk (${reg.producer})`);
      continue;
    }
    const fixtureFactory = CONTRACT_FIXTURES[source];
    if (typeof fixtureFactory !== "function") {
      failures.push(`${label}: source "${source}" missing contract smoke fixture`);
      continue;
    }
    const signals = readerFn(fixtureFactory());
    if (!Array.isArray(signals) || signals.length === 0) {
      failures.push(`${label}: source "${source}" reader ${reg.reader} returned 0 signals on contract fixture`);
      continue;
    }
    checked.push({ source, reader: reg.reader, producer: reg.producer, artifact: reg.artifact });
  }
  return { label, policyPath, failures, checked };
}

/* Vendored zero-install bundles must exist in both templates/ and the deployed
 * scripts/ mirror, be byte-identical, and match a deterministic rebuild. */
const VENDOR_BUNDLES = ["zod.cjs", "picomatch.cjs"];

function checkVendor(root) {
  const failures = [];
  const checked = [];
  const templateDir = path.join(root, "templates", "scripts", "qa", "vendor");
  const deployedDir = path.join(root, "scripts", "qa", "vendor");
  const hasVendor = fs.existsSync(templateDir) || fs.existsSync(deployedDir);
  if (!hasVendor) return { failures, checked, present: false };
  for (const name of VENDOR_BUNDLES) {
    const t = path.join(templateDir, name);
    const d = path.join(deployedDir, name);
    if (!fs.existsSync(t)) failures.push(`vendor: missing templates/scripts/qa/vendor/${name}`);
    if (!fs.existsSync(d)) failures.push(`vendor: missing scripts/qa/vendor/${name}`);
    if (fs.existsSync(t) && fs.existsSync(d)) {
      const tb = fs.readFileSync(t);
      const db = fs.readFileSync(d);
      if (!tb.equals(db)) failures.push(`vendor: scripts/qa/vendor/${name} is not byte-identical to templates/scripts/qa/vendor/${name}`);
      checked.push(name);
    }
  }
  const builder = path.join(root, "tools", "build-vendor.mjs");
  /* The rebuild check needs the esbuild devDependency. CI runs `npm test`
   * without installing dependencies, so existence and template/deployed parity
   * stay unconditional while the rebuild is checked whenever esbuild resolves. */
  let hasEsbuild = false;
  try {
    require.resolve("esbuild", { paths: [root] });
    hasEsbuild = true;
  } catch {
    hasEsbuild = false;
  }
  if (checked.length && hasEsbuild && fs.existsSync(builder)) {
    const r = spawnSync(process.execPath, [builder, "--check"], { cwd: root, encoding: "utf8" });
    if (r.status !== 0) {
      const detail = `${r.stdout || ""}${r.stderr || ""}`.trim().split(/\r?\n/).filter(Boolean).join("; ");
      failures.push(`vendor: build-vendor --check failed${detail ? ` — ${detail}` : ""}`);
    }
  }
  return { failures, checked, present: true };
}

function runCheck(root) {
  const targets = [];
  const projectPolicy = path.join(root, ".agents", "heal.json");
  const templatePolicy = path.join(root, "templates", ".agents", "heal.json");
  if (fs.existsSync(projectPolicy)) targets.push({ path: projectPolicy, label: ".agents/heal.json" });
  if (fs.existsSync(templatePolicy)) targets.push({ path: templatePolicy, label: "templates/.agents/heal.json" });

  const vendor = checkVendor(root);

  if (!targets.length) {
    // Project without .agents/heal.json yet: validate DEFAULT_POLICY against registry + producers.
    const failures = [...vendor.failures];
    const checked = [];
    for (const source of healLib.DEFAULT_POLICY.sources) {
      const reg = healLib.SOURCE_REGISTRY[source];
      if (!reg || !reg.implemented || typeof healLib[reg.reader] !== "function" || !resolveProducer(root, reg.producer)) {
        failures.push(`DEFAULT_POLICY: source "${source}" missing reader or producer`);
      } else {
        checked.push({ source, reader: reg.reader, producer: reg.producer, artifact: reg.artifact });
      }
    }
    return {
      ok: failures.length === 0,
      results: [{ label: "DEFAULT_POLICY", failures, checked }, { label: "vendor", failures: vendor.failures, checked: vendor.checked }],
      failures,
    };
  }

  const results = targets.map((t) => checkPolicyFile(root, t.path, t.label));
  results.push({ label: "vendor", failures: vendor.failures, checked: vendor.checked });
  const failures = results.flatMap((r) => r.failures);
  return { ok: failures.length === 0, results, failures };
}

function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  const root = path.resolve(args.root || process.cwd());
  const outcome = runCheck(root);
  if (args.json) {
    console.log(JSON.stringify({ schema: "heal-sources-check/1", ...outcome }, null, 2));
  } else if (outcome.ok) {
    const summary = outcome.results
      .map((r) => `${r.label} (${r.checked.map((c) => c.source).join(", ")})`)
      .join("; ");
    console.log(`test:sources PASS — ${summary}`);
  } else {
    console.error("test:sources FAIL:");
    for (const f of outcome.failures) console.error(`  - ${f}`);
  }
  return outcome.ok ? 0 : 1;
}

if (require.main === module) {
  process.exitCode = main();
}

module.exports = { CONTRACT_FIXTURES, checkPolicyFile, runCheck, main };
