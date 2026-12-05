#!/usr/bin/env node
"use strict";
/*
 * doctor-artifact — scheduled local readiness & drift producer (F-080 Phase C).
 *
 * Writes `.agents/qa-runs/doctor/latest.json` in the main checkout so the
 * self-healing loop (`doctor` and `drift` sources) observes real readiness and
 * manifest drift without needing the global `agent-harness` CLI in PATH.
 *
 * Usage:
 *   node scripts/qa/doctor-artifact.js [--root <dir>] [--unit-dir <dir>] [--json] [--no-write]
 */

const fs = require("fs");
const path = require("path");
const os = require("os");
const crypto = require("crypto");
const { spawnSync } = require("child_process");
const healLib = require("./heal-lib.js");

const SCHEMA = "doctor-latest/1";
const REPORT_REL = ".agents/qa-runs/doctor/latest.json";

function parseArgs(argv) {
  const out = { root: null, unitDir: null, json: false, noWrite: false, help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--json") out.json = true;
    else if (a === "--no-write") out.noWrite = true;
    else if (a === "--help" || a === "-h") out.help = true;
    else if (a === "--root") out.root = argv[++i];
    else if (a.startsWith("--root=")) out.root = a.slice(7);
    else if (a === "--unit-dir") out.unitDir = argv[++i];
    else if (a.startsWith("--unit-dir=")) out.unitDir = a.slice(11);
  }
  return out;
}

function mainCheckout(root) {
  try {
    const r = spawnSync("git", ["-C", root, "rev-parse", "--path-format=absolute", "--git-common-dir"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 3000,
    });
    if (r.status === 0 && r.stdout) {
      const clean = r.stdout.trim().replace(/[\\/]+$/, "");
      if (clean) return path.basename(clean) === ".git" ? path.dirname(clean) : clean;
    }
  } catch (_) {
    /* non-git directory */
  }
  return root;
}

function sha256(text) {
  return crypto.createHash("sha256").update(String(text).replace(/\r\n/g, "\n")).digest("hex");
}

function stripNextDevMarker(text) {
  return String(text).replace(/\r\n/g, "\n").replace(/\n*<!-- agent-harness:next-dev -->[\s\S]*$/m, "");
}

function harnessAgentsOwned(text) {
  return stripNextDevMarker(text).replace(/\s+$/, "") + "\n";
}

function repoSlug(root) {
  const base = path.basename(path.resolve(root)).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  return base || "project";
}

/* Compare disk contents of manifest-tracked harness files against `.harness.json`.
 * Mirrors `bin/agent-harness.js` sha256 + `AGENTS.md` marker stripping. */
function computeManifestDrift(root) {
  const cfgPath = path.join(root, ".harness.json");
  if (!fs.existsSync(cfgPath)) return { present: false, version: null, drifted: [], error: null };
  let cfg;
  try {
    cfg = JSON.parse(fs.readFileSync(cfgPath, "utf8"));
  } catch (e) {
    return { present: true, version: null, drifted: [], error: `invalid .harness.json: ${e.message}` };
  }
  const files = cfg && typeof cfg.files === "object" && cfg.files ? cfg.files : {};
  const drifted = [];
  for (const [rel, expected] of Object.entries(files)) {
    const key = rel.replace(/\\/g, "/");
    if (
      key === ".gitattributes" ||
      key === "package.json" ||
      key === ".ignore" ||
      key === "opencode.json" ||
      key === "BACKLOG.md" ||
      key === ".agents/heal.json" ||
      key === ".agents/nightly.json" ||
      key === ".agents/feedback.json"
    ) {
      continue;
    }
    const abs = path.join(root, rel);
    if (!fs.existsSync(abs)) {
      drifted.push(key);
      continue;
    }
    try {
      const content = fs.readFileSync(abs, "utf8");
      const actual = key === "AGENTS.md" ? sha256(harnessAgentsOwned(content)) : sha256(content);
      if (actual !== expected) drifted.push(key);
    } catch (_) {
      drifted.push(key);
    }
  }
  return { present: true, version: cfg.version || null, drifted, error: null };
}

/* Bounded feedback-loop health for the self-healing loop. A missing or corrupt
 * ledger returns null, never a doctor failure: a clean project has no captured
 * signal yet. The block is small enough to ride the artifact every cycle. */
function feedbackSnapshot(root, nowIso) {
  try {
    const feedback = require("../feedback.js");
    const lib = require("./feedback-lib.js");
    const dir = feedback.ledgerDir(root, {});
    if (!fs.existsSync(dir)) return null;
    const items = feedback.readItems(dir);
    let policy = null;
    try {
      policy = feedback.loadPolicy(root);
    } catch (_) {
      policy = lib.defaultPolicy();
    }
    const health = lib.feedbackHealth(items, policy, nowIso);
    return {
      status: health.status,
      mode: health.mode,
      open: health.open,
      oldest_open_hours: health.oldest_open_hours,
      lessons: health.lessons,
      playbook_ready: health.playbook_ready,
      reasons: health.reasons.slice(0, 3),
    };
  } catch (_) {
    return null;
  }
}

function collectDoctorArtifact(root, opts = {}) {
  const mainRoot = mainCheckout(path.resolve(root));
  const now = opts.now || Date.now();
  const at = new Date(now).toISOString();
  const checks = [];
  const add = (level, label, detail) => checks.push({ level, label, detail });

  const gitCheck = spawnSync("git", ["-C", mainRoot, "rev-parse", "--git-dir"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  });
  if (gitCheck.status !== 0) add("fail", "git repository", "not a git repository");
  else add("ok", "git repository", mainRoot);

  const driftInfo = computeManifestDrift(mainRoot);
  if (driftInfo.error) {
    add("fail", "harness manifest", driftInfo.error);
  } else if (!driftInfo.present) {
    add("warn", "harness deployed", "no .harness.json");
  } else {
    add("ok", "harness deployed", `v${driftInfo.version || "?"}`);
    add(
      driftInfo.drifted.length === 0 ? "ok" : "warn",
      "harness drift",
      driftInfo.drifted.length === 0
        ? "0 drifted file(s)"
        : `${driftInfo.drifted.length} drifted file(s): ${driftInfo.drifted.slice(0, 5).join(", ")}`
    );
  }

  let policy = null;
  const healPath = path.join(mainRoot, ".agents", "heal.json");
  if (fs.existsSync(healPath)) {
    try {
      const doc = JSON.parse(fs.readFileSync(healPath, "utf8"));
      policy = healLib.validatePolicy(doc, { allowPlannedSources: opts.allowPlannedSources === true });
      add("ok", "heal policy", `mode=${policy.mode}`);
    } catch (e) {
      add("fail", "heal policy", e.message);
    }
  } else {
    add("ok", "heal policy", "not configured (mode=off)");
  }

  const healActive = !!(policy && policy.mode !== "off" && !policy.kill_switch);
  const slug = repoSlug(mainRoot);
  const unitDir = path.resolve(
    opts.unitDir ||
      process.env.AGENT_HEAL_UNIT_DIR ||
      process.env.AGENT_NIGHTLY_UNIT_DIR ||
      path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config"), "systemd", "user")
  );

  if (healActive) {
    const healTimer = path.join(unitDir, `agent-heal-${slug}.timer`);
    if (fs.existsSync(healTimer)) add("ok", "heal timer", `${path.basename(healTimer)} installed`);
    else add("fail", "heal timer", `${path.basename(healTimer)} missing — run \`node scripts/heal.js init --with-nightly\``);

    const sources = new Set(Array.isArray(policy.sources) ? policy.sources : []);
    if (sources.has("nightly")) {
      const nightlyTimer = path.join(unitDir, `agent-nightly-${slug}.timer`);
      if (fs.existsSync(nightlyTimer)) add("ok", "nightly timer", `${path.basename(nightlyTimer)} installed`);
      else add("fail", "nightly timer", `${path.basename(nightlyTimer)} missing — run \`node scripts/heal.js init --with-nightly\``);

      const nightlyPath = path.join(mainRoot, ".agents", "qa-runs", "nightly", "latest.json");
      const maxAgeSec = (policy.source_freshness_sec && policy.source_freshness_sec.nightly) || 48 * 3600;
      if (!fs.existsSync(nightlyPath)) {
        add("fail", "last nightly", "missing .agents/qa-runs/nightly/latest.json — run `npm run nightly -- run`");
      } else {
        try {
          const doc = JSON.parse(fs.readFileSync(nightlyPath, "utf8"));
          // `stamp` is a stable run id (`YYYY-MM-DDTHHMM`), not ISO-8601 — it is
          // truthy but unparseable, so first-parseable (not first-truthy) is
          // required or the artifact reports a false "missing valid timestamp".
          const candidates = [doc.finishedAt, doc.startedAt, doc.generated_at, doc.at, doc.stamp];
          let ms = NaN;
          for (const ts of candidates) {
            if (!ts) continue;
            const parsed = Date.parse(ts);
            if (Number.isFinite(parsed)) {
              ms = parsed;
              break;
            }
          }
          if (!Number.isFinite(ms)) {
            add("fail", "last nightly", "nightly/latest.json missing valid timestamp");
          } else if ((now - ms) / 1000 > maxAgeSec) {
            const ageHours = Math.round((now - ms) / 3600000);
            add("fail", "last nightly", `stale (${ageHours}h old > ${Math.round(maxAgeSec / 3600)}h limit)`);
          } else {
            add("ok", "last nightly", `${doc.verdict || "ok"} @ ${new Date(ms).toISOString()}`);
          }
        } catch (e) {
          add("fail", "last nightly", `unreadable nightly/latest.json: ${e.message}`);
        }
      }
    }
  }

  const failuresList = checks.filter((c) => c.level === "fail");
  const warningsList = checks.filter((c) => c.level === "warn");
  const artifact = {
    schema: SCHEMA,
    at,
    ok: failuresList.length === 0,
    failures: failuresList.length,
    warnings: warningsList.length,
    drift: driftInfo.drifted.length,
    drifted_files: driftInfo.drifted,
    version: driftInfo.version,
    error: failuresList.length ? `${failuresList[0].label}: ${failuresList[0].detail}` : null,
    reportRel: REPORT_REL,
    feedback: feedbackSnapshot(mainRoot, at),
    checks,
  };
  return { mainRoot, artifact };
}

function writeDoctorArtifact(mainRoot, artifact) {
  const dest = path.join(mainRoot, REPORT_REL);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const tmp = `${dest}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(artifact, null, 2) + "\n", "utf8");
  fs.renameSync(tmp, dest);
  return dest;
}

function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  if (args.help) {
    console.log("Usage: node scripts/qa/doctor-artifact.js [--root <dir>] [--unit-dir <dir>] [--json] [--no-write]");
    return 0;
  }
  const root = path.resolve(args.root || process.cwd());
  const { mainRoot, artifact } = collectDoctorArtifact(root, { unitDir: args.unitDir });
  let written = null;
  if (!args.noWrite) written = writeDoctorArtifact(mainRoot, artifact);
  if (args.json) {
    console.log(JSON.stringify({ ...artifact, written }, null, 2));
  } else {
    console.log(
      `doctor-artifact: ${artifact.ok ? "ok" : "FAIL"} (${artifact.failures} failure(s), ${artifact.warnings} warning(s), drift=${artifact.drift})${written ? ` -> ${written}` : ""}`
    );
  }
  return artifact.ok && artifact.drift === 0 ? 0 : 1;
}

if (require.main === module) {
  process.exitCode = main();
}

module.exports = {
  SCHEMA,
  REPORT_REL,
  computeManifestDrift,
  feedbackSnapshot,
  collectDoctorArtifact,
  writeDoctorArtifact,
  main,
};
