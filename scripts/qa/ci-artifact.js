#!/usr/bin/env node
"use strict";
/*
 * ci-artifact — write the CI observation artifact consumed by the self-healing
 * `ci` source (F-079 Phase 3).
 *
 * The reader is deliberately separate from the producer: this script asks
 * GitHub Actions for the recent runs on the observed branch and writes a
 * bounded artifact under `.agents/qa-runs/ci/`. `heal-sources.js` reads that
 * artifact on every poll. Absence of a fresh artifact is `unobserved`/`stale`,
 * never green.
 *
 * If the observation itself fails (missing `gh`, auth, network), nothing is
 * written: a failed observation must not look like an observed-green repo.
 *
 * Usage:
 *   node scripts/qa/ci-artifact.js [--root <dir>] [--out <file>]
 *     [--limit N] [--branch <name>] [--workflow <name>] [--sha <prefix>]
 *     [--runs-json <file>] [--jobs-json <file>] [--json]
 *
 * Offline mode (`--runs-json` / `--jobs-json`) uses the exact `ci-triage` row
 * shape so the producer contract is testable without a network or a GitHub
 * account.
 *
 * Exit: 0 = artifact written, 2 = could not observe (nothing written).
 */

const fs = require("fs");
const path = require("path");
const triage = require("./ci-triage.js");

const SCHEMA = "ci-artifact/1";
const DEFAULT_LIMIT = 20;

const usage = `Usage: node scripts/qa/ci-artifact.js [--root <dir>] [--out <file>]
       [--limit N] [--branch <name>] [--workflow <name>] [--sha <prefix>]
       [--runs-json <file>] [--jobs-json <file>] [--json]`;

function parseArgs(argv) {
  const out = {
    root: null,
    out: null,
    limit: DEFAULT_LIMIT,
    branch: null,
    workflow: null,
    sha: null,
    runsJson: null,
    jobsJson: null,
    json: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--root") out.root = argv[++i];
    else if (a.startsWith("--root=")) out.root = a.slice(7);
    else if (a === "--out") out.out = argv[++i];
    else if (a.startsWith("--out=")) out.out = a.slice(6);
    else if (a === "--limit") out.limit = Number(argv[++i]) || DEFAULT_LIMIT;
    else if (a.startsWith("--limit=")) out.limit = Number(a.slice(8)) || DEFAULT_LIMIT;
    else if (a === "--branch") out.branch = argv[++i];
    else if (a.startsWith("--branch=")) out.branch = a.slice(9);
    else if (a === "--workflow") out.workflow = argv[++i];
    else if (a.startsWith("--workflow=")) out.workflow = a.slice(11);
    else if (a === "--sha") out.sha = argv[++i];
    else if (a.startsWith("--sha=")) out.sha = a.slice(6);
    else if (a === "--runs-json") out.runsJson = argv[++i];
    else if (a.startsWith("--runs-json=")) out.runsJson = a.slice(12);
    else if (a === "--jobs-json") out.jobsJson = argv[++i];
    else if (a.startsWith("--jobs-json=")) out.jobsJson = a.slice(12);
    else if (a === "--json") out.json = true;
    else if (a === "--help" || a === "-h") out.help = true;
  }
  return out;
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

function pickRow(row) {
  return {
    id: row.id || null,
    name: row.name || null,
    sha: row.sha || null,
    url: row.url || null,
    verdict: row.verdict || "unknown",
    reason: row.reason || null,
    fix: row.fix || null,
    failedJobs: Array.isArray(row.failedJobs) ? row.failedJobs.slice(0, 20) : [],
    createdAt: row.createdAt || null,
    updatedAt: row.updatedAt || null,
  };
}

function attachTimes(rows, runs) {
  const byId = new Map((runs || []).map((r) => [String(r && (r.databaseId || r.id)), r]));
  return rows.map((row) => {
    const raw = byId.get(String(row.id)) || {};
    return { ...row, createdAt: raw.createdAt || null, updatedAt: raw.updatedAt || null };
  });
}

/* Ask GitHub for recent runs (optionally one workflow, one branch) and triage
 * them. A missing `gh` or a failed call throws; callers must not write an
 * artifact in that case. */
function observeLive(root, args) {
  const got = triage.fetchRuns(root, args.limit, args.workflow, { branch: args.branch });
  if (!got.ok) throw new Error(`could not read CI runs (${got.error})`);
  let runs = got.runs || [];
  if (args.sha) runs = runs.filter((r) => String(r.headSha || r.head_sha || "").startsWith(String(args.sha)));
  const jobsByRun = {};
  for (const run of runs) {
    const id = run && (run.databaseId || run.id);
    if (!id) continue;
    const row = triage.triageRun(run, null);
    if (row.verdict !== "failed" && row.verdict !== "infra-block") continue;
    const jobs = triage.fetchJobs(root, id);
    if (jobs.ok) jobsByRun[id] = jobs.jobs;
  }
  return { source: "gh", runs: attachTimes(triage.triageRuns(runs, jobsByRun), runs) };
}

/* Offline mode: the caller supplies the raw `gh run list` document (and
 * optionally a run-id -> jobs map) so the mapping is covered without a
 * network. */
function observeOffline(args) {
  const doc = readJson(args.runsJson);
  let runs = Array.isArray(doc) ? doc : doc.runs || [];
  if (args.branch) {
    runs = runs.filter((r) => !r.headBranchName || String(r.headBranchName) === String(args.branch));
  }
  if (args.sha) runs = runs.filter((r) => String(r.headSha || r.head_sha || "").startsWith(String(args.sha)));
  const jobsByRun = args.jobsJson ? readJson(args.jobsJson) : {};
  return { source: "offline", runs: attachTimes(triage.triageRuns(runs, jobsByRun), runs) };
}

function buildArtifact(observed, args, nowIso) {
  return {
    schema: SCHEMA,
    at: nowIso,
    branch: args.branch || null,
    workflow: args.workflow || null,
    source: observed.source,
    limit: args.limit,
    runs: observed.runs.map(pickRow),
  };
}

function writeAtomic(file, doc) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(doc, null, 2)}\n`);
  fs.renameSync(tmp, file);
}

function main(argv = process.argv.slice(2), opts = {}) {
  const args = parseArgs(argv);
  if (args.help) {
    console.log(usage);
    return 0;
  }
  const root = path.resolve(args.root || process.cwd());
  const out = path.resolve(root, args.out || ".agents/qa-runs/ci/latest.json");
  const now = opts.now || new Date().toISOString();

  let observed;
  try {
    observed = args.runsJson ? observeOffline(args) : observeLive(root, args);
  } catch (e) {
    if (args.json) console.log(JSON.stringify({ schema: SCHEMA, ok: false, error: e.message }, null, 2));
    else console.error(`ci-artifact: ${e.message} — no artifact written (not an observed-green repo)`);
    return 2;
  }

  const artifact = buildArtifact(observed, args, now);
  writeAtomic(out, artifact);
  if (args.json) console.log(JSON.stringify({ schema: SCHEMA, ok: true, out, artifact }, null, 2));
  else {
    const failed = artifact.runs.filter((r) => r.verdict === "failed" || r.verdict === "infra-block").length;
    console.log(`ci-artifact: wrote ${out} (${artifact.runs.length} run(s), ${failed} red, source=${artifact.source})`);
  }
  return 0;
}

if (require.main === module) {
  process.exitCode = main();
}

module.exports = { SCHEMA, buildArtifact, main, observeLive, observeOffline, parseArgs, pickRow, writeAtomic };
