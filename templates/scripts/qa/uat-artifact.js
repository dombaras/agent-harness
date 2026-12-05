#!/usr/bin/env node
"use strict";
/*
 * uat-artifact — write the UAT deploy/health observation consumed by the
 * self-healing `uat` source (F-079 Phase 3).
 *
 * UAT is project-owned: the producer is a no-op (and writes nothing) until a
 * health URL or a deploy state exists. A configured but unreachable UAT is an
 * observed red, never a silent green. Deploy state comes from `.agents/uat.json`
 * (`{ health_url, deploy: { status, sha, run_url } }`) or `--deploy-json`.
 *
 * Usage:
 *   node scripts/qa/uat-artifact.js [--root <dir>] [--out <file>]
 *     [--url <health-url>] [--config <file>] [--deploy-json <file>]
 *     [--timeout-ms N] [--json]
 *
 * Exit: 0 = artifact written or not configured; 2 = usage/config error.
 */

const fs = require("fs");
const path = require("path");

const SCHEMA = "uat-artifact/1";
const DEFAULT_TIMEOUT_MS = 10000;

const usage = `Usage: node scripts/qa/uat-artifact.js [--root <dir>] [--out <file>]
       [--url <health-url>] [--config <file>] [--deploy-json <file>]
       [--timeout-ms N] [--json]`;

function parseArgs(argv) {
  const out = { root: null, out: null, url: null, config: null, deployJson: null, timeoutMs: DEFAULT_TIMEOUT_MS, json: false, help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--root") out.root = argv[++i];
    else if (a.startsWith("--root=")) out.root = a.slice(7);
    else if (a === "--out") out.out = argv[++i];
    else if (a.startsWith("--out=")) out.out = a.slice(6);
    else if (a === "--url") out.url = argv[++i];
    else if (a.startsWith("--url=")) out.url = a.slice(6);
    else if (a === "--config") out.config = argv[++i];
    else if (a.startsWith("--config=")) out.config = a.slice(9);
    else if (a === "--deploy-json") out.deployJson = argv[++i];
    else if (a.startsWith("--deploy-json=")) out.deployJson = a.slice(14);
    else if (a === "--timeout-ms") out.timeoutMs = Number(argv[++i]) || DEFAULT_TIMEOUT_MS;
    else if (a.startsWith("--timeout-ms=")) out.timeoutMs = Number(a.slice(13)) || DEFAULT_TIMEOUT_MS;
    else if (a === "--json") out.json = true;
    else if (a === "--help" || a === "-h") out.help = true;
  }
  return out;
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

function loadConfig(root, args) {
  if (args.deployJson) {
    const doc = readJson(path.resolve(args.deployJson));
    return {
      source: "offline",
      health_url: args.url || doc.url || null,
      deploy: doc.deploy || null,
      ok: typeof doc.ok === "boolean" ? doc.ok : undefined,
      status_code: Number.isInteger(doc.status_code) ? doc.status_code : null,
      reason: doc.reason || null,
    };
  }
  const file = path.resolve(root, args.config || ".agents/uat.json");
  const doc = fs.existsSync(file) ? readJson(file) : {};
  return { source: "config", health_url: args.url || doc.health_url || null, deploy: doc.deploy || null, ok: undefined, status_code: null, reason: null };
}

async function probe(url, timeoutMs) {
  const controller = typeof AbortSignal !== "undefined" && AbortSignal.timeout ? AbortSignal.timeout(timeoutMs) : undefined;
  const res = await fetch(url, { signal: controller, redirect: "follow" });
  let body = "";
  try {
    body = (await res.text()).slice(0, 4000);
  } catch (_) {
    body = "";
  }
  return { ok: res.ok, status_code: res.status, reason: res.ok ? null : `HTTP ${res.status}${body ? `: ${body.replace(/\s+/g, " ").slice(0, 300)}` : ""}` };
}

function writeAtomic(file, doc) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(doc, null, 2)}\n`);
  fs.renameSync(tmp, file);
}

async function main(argv = process.argv.slice(2), opts = {}) {
  const args = parseArgs(argv);
  if (args.help) {
    console.log(usage);
    return 0;
  }
  const root = path.resolve(args.root || process.cwd());
  const out = path.resolve(root, args.out || ".agents/qa-runs/uat/latest.json");
  const now = opts.now || new Date().toISOString();

  let cfg;
  try {
    cfg = loadConfig(root, args);
  } catch (e) {
    console.error(`uat-artifact: ${e.message} — no artifact written`);
    return 2;
  }

  const deployFailed = !!cfg.deploy && String(cfg.deploy.status || "").toLowerCase() === "failure";
  if (!cfg.health_url && !cfg.deploy) {
    if (args.json) console.log(JSON.stringify({ schema: SCHEMA, ok: true, configured: false, out: null }, null, 2));
    else console.log("uat-artifact: UAT not configured (no health_url or deploy state) — no artifact written");
    return 0;
  }

  let health = { ok: true, status_code: null, reason: null };
  if (cfg.health_url && cfg.ok === undefined) {
    try {
      health = await probe(cfg.health_url, args.timeoutMs);
    } catch (e) {
      health = { ok: false, status_code: 0, reason: `UAT probe failed: ${e.message}` };
    }
  } else if (cfg.ok !== undefined) {
    health = { ok: cfg.ok, status_code: cfg.status_code, reason: cfg.reason };
  }

  const artifact = {
    schema: SCHEMA,
    at: now,
    url: cfg.health_url || null,
    ok: health.ok && !deployFailed,
    status_code: health.status_code,
    reason: deployFailed ? `UAT deploy failed${cfg.deploy && cfg.deploy.sha ? ` for ${String(cfg.deploy.sha).slice(0, 7)}` : ""}` : health.reason,
    deploy_status: cfg.deploy ? String(cfg.deploy.status || "unknown").toLowerCase() : null,
    sha: (cfg.deploy && cfg.deploy.sha) || null,
    run_url: (cfg.deploy && cfg.deploy.run_url) || null,
    source: cfg.source,
  };
  writeAtomic(out, artifact);
  if (args.json) console.log(JSON.stringify({ schema: SCHEMA, ok: true, configured: true, out, artifact }, null, 2));
  else console.log(`uat-artifact: wrote ${out} (ok=${artifact.ok}${artifact.status_code != null ? `, HTTP ${artifact.status_code}` : ""})`);
  return 0;
}

if (require.main === module) {
  main().then((code) => {
    process.exitCode = code;
  });
}

module.exports = { SCHEMA, loadConfig, main, parseArgs, probe, writeAtomic };
