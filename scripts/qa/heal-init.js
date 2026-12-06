#!/usr/bin/env node
"use strict";
/*
 * heal-init — per-repo systemd --user timer rendering and installer (F-080 Phase E).
 *
 * Extracted from heal.js to keep scripts under the 1000-line quality ceiling (P3).
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
const healLib = require("./heal-lib.js");
const store = require("./heal-store.js");

function repoSlug(root) {
  const base = path.basename(path.resolve(root)).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  return base || "project";
}

function formatSystemdInterval(ms) {
  const sec = Math.max(1, Math.round(ms / 1000));
  if (sec % 3600 === 0) return `${sec / 3600}h`;
  if (sec % 60 === 0) return `${sec / 60}min`;
  return `${sec}s`;
}

function resolveProjectScript(root, rel) {
  const deployed = path.join(root, rel);
  if (fs.existsSync(deployed)) return deployed;
  const tpl = path.join(root, "templates", rel);
  if (fs.existsSync(tpl)) return tpl;
  return deployed;
}

/* Pure unit-file renderer for per-repo systemd --user scheduling (Phase E). */
function renderHealUnits(opts) {
  const root = path.resolve(opts.root);
  const slug = opts.slug || repoSlug(root);
  const nodeBin = opts.nodeBin || process.execPath;
  // A scheduler has no interactive PATH: pin the node bin dir (where npm lives)
  // plus the system dirs so any tool a heal producer shells out to resolves.
  const unitPath = [path.dirname(nodeBin), "/usr/local/sbin", "/usr/local/bin", "/usr/sbin", "/usr/bin", "/sbin", "/bin"].join(":");
  const healScript = opts.healScript || resolveProjectScript(root, path.join("scripts", "heal.js"));
  const doctorScript = opts.doctorScript || resolveProjectScript(root, path.join("scripts", "qa", "doctor-artifact.js"));
  const intervalStr = formatSystemdInterval((opts.intervalSec || 300) * 1000);
  const doctorIntervalStr = opts.doctorInterval || "6h";
  const agent = opts.agent ? String(opts.agent) : null;
  const agentArg = agent ? ` --agent ${agent}` : "";
  const healUnit = `agent-heal-${slug}`;
  const doctorUnit = `agent-doctor-${slug}`;
  const healOutLog = path.join(root, ".agents", "qa-runs", "heal", "run.out.log");
  const healErrLog = path.join(root, ".agents", "qa-runs", "heal", "run.err.log");
  const doctorOutLog = path.join(root, ".agents", "qa-runs", "doctor", "run.out.log");
  const doctorErrLog = path.join(root, ".agents", "qa-runs", "doctor", "run.err.log");

  return {
    slug,
    healUnit,
    doctorUnit,
    files: {
      [`${healUnit}.service`]: [
        "[Unit]",
        `Description=agent-harness self-healing run for ${slug}`,
        "",
        "[Service]",
        "Type=oneshot",
        `WorkingDirectory=${root}`,
        `Environment=PATH=${unitPath}`,
        `ExecStart=${nodeBin} ${healScript} run --root ${root}${agentArg} --refresh-sources`,
        "TimeoutStartSec=300",
        `StandardOutput=append:${healOutLog}`,
        `StandardError=append:${healErrLog}`,
        "",
      ].join("\n"),
      [`${healUnit}.timer`]: [
        "[Unit]",
        `Description=Run agent-harness self-healing loop for ${slug} every ${intervalStr}`,
        "",
        "[Timer]",
        "OnBootSec=2min",
        `OnUnitActiveSec=${intervalStr}`,
        "RandomizedDelaySec=30s",
        "AccuracySec=30s",
        `Unit=${healUnit}.service`,
        "",
        "[Install]",
        "WantedBy=timers.target",
        "",
      ].join("\n"),
      [`${doctorUnit}.service`]: [
        "[Unit]",
        `Description=agent-harness doctor artifact check for ${slug}`,
        "",
        "[Service]",
        "Type=oneshot",
        `WorkingDirectory=${root}`,
        `Environment=PATH=${unitPath}`,
        `ExecStart=${nodeBin} ${doctorScript} --root ${root}`,
        "TimeoutStartSec=120",
        `StandardOutput=append:${doctorOutLog}`,
        `StandardError=append:${doctorErrLog}`,
        "",
      ].join("\n"),
      [`${doctorUnit}.timer`]: [
        "[Unit]",
        `Description=Run agent-harness doctor artifact check for ${slug} every ${doctorIntervalStr}`,
        "",
        "[Timer]",
        "OnBootSec=3min",
        `OnUnitActiveSec=${doctorIntervalStr}`,
        "RandomizedDelaySec=60s",
        "Persistent=true",
        `Unit=${doctorUnit}.service`,
        "",
        "[Install]",
        "WantedBy=timers.target",
        "",
      ].join("\n"),
    },
  };
}

function hasSystemdUser() {
  const r = spawnSync("systemctl", ["--user", "show-environment"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  return r.status === 0;
}

function tailOut(text, lines = 2) {
  return String(text || "").trim().split(/\r?\n/).slice(-lines).join(" ");
}

function initHealRepo(root, args, deps) {
  const { loadPolicy, savePolicy, parseInterval, policyRel } = deps;
  const mainRoot = store.mainCheckout(path.resolve(root));
  const unitDir = path.resolve(
    args.unitDir ||
      process.env.AGENT_HEAL_UNIT_DIR ||
      path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config"), "systemd", "user")
  );
  const slug = repoSlug(mainRoot);
  const healUnit = `agent-heal-${slug}`;
  const doctorUnit = `agent-doctor-${slug}`;
  const skipSystemctl = args.noSystemctl || process.env.AGENT_HEAL_SKIP_SYSTEMCTL === "1";
  const systemdLive = !skipSystemctl && hasSystemdUser();

  if (args.uninstall) {
    const removed = [];
    for (const timer of [`${healUnit}.timer`, `${doctorUnit}.timer`]) {
      if (systemdLive && !args.dryRun) {
        spawnSync("systemctl", ["--user", "disable", "--now", timer], { stdio: "ignore" });
      }
    }
    for (const name of [`${healUnit}.service`, `${healUnit}.timer`, `${doctorUnit}.service`, `${doctorUnit}.timer`]) {
      const target = path.join(unitDir, name);
      if (fs.existsSync(target)) {
        if (!args.dryRun) fs.rmSync(target, { force: true });
        removed.push(target);
      }
    }
    if (systemdLive && !args.dryRun) spawnSync("systemctl", ["--user", "daemon-reload"], { stdio: "ignore" });
    if (args.json) return { code: 0, out: JSON.stringify({ schema: "heal-init/1", action: "uninstall", root: mainRoot, slug, unit_dir: unitDir, removed, dry_run: !!args.dryRun }, null, 2) };
    return { code: 0, out: `heal init --uninstall (${slug}): removed ${removed.length} unit file(s)` };
  }

  let policyInfo = loadPolicy(mainRoot, { allowPlannedSources: args.allowPlannedSources });
  let policyWritten = false;
  if (!policyInfo.exists) {
    const nextPolicy = { ...healLib.DEFAULT_POLICY };
    if (!args.dryRun) savePolicy(mainRoot, nextPolicy);
    policyWritten = true;
    policyInfo = { policy: nextPolicy, file: path.join(mainRoot, policyRel), exists: true };
  }

  const intervalMs = args.interval ? parseInterval(args.interval, policyInfo.policy.poll_interval_sec) : (policyInfo.policy.poll_interval_sec || 300) * 1000;
  const agent = args.agent || (policyInfo.policy.repair && policyInfo.policy.repair.agent) || "auto";
  const rendered = renderHealUnits({
    root: mainRoot,
    slug,
    intervalSec: Math.round(intervalMs / 1000),
    doctorInterval: args.doctorInterval || "6h",
    agent,
  });

  const writtenUnits = [];
  if (!args.dryRun) {
    fs.mkdirSync(path.join(mainRoot, ".agents", "qa-runs", "heal"), { recursive: true });
    fs.mkdirSync(path.join(mainRoot, ".agents", "qa-runs", "doctor"), { recursive: true });
    fs.mkdirSync(unitDir, { recursive: true });
  }
  for (const [name, content] of Object.entries(rendered.files)) {
    const dest = path.join(unitDir, name);
    if (!args.dryRun) fs.writeFileSync(dest, content, "utf8");
    writtenUnits.push(dest);
  }

  const systemctlStatus = skipSystemctl ? "skipped" : systemdLive ? "enabled" : "unavailable";
  if (systemdLive && !args.dryRun) {
    const reload = spawnSync("systemctl", ["--user", "daemon-reload"], { encoding: "utf8" });
    if (reload.status !== 0) throw new Error(`systemctl daemon-reload failed: ${tailOut(reload.stderr)}`);
    for (const timer of [`${healUnit}.timer`, `${doctorUnit}.timer`]) {
      const en = spawnSync("systemctl", ["--user", "enable", "--now", timer], { encoding: "utf8" });
      if (en.status !== 0) throw new Error(`systemctl enable --now ${timer} failed: ${tailOut(en.stderr)}`);
    }
  }

  let nightlyResult = null;
  if (args.withNightly) {
    const nightlyScript = resolveProjectScript(mainRoot, path.join("scripts", "setup-nightly.sh"));
    if (!fs.existsSync(nightlyScript)) {
      throw new Error(`setup-nightly.sh not found at ${nightlyScript}`);
    }
    const nArgs = [nightlyScript, "install"];
    if (args.nightlyTime) nArgs.push("--time", args.nightlyTime);
    if (args.force) nArgs.push("--force");
    if (args.dryRun) nArgs.push("--dry-run");
    if (args.noSystemctl) nArgs.push("--no-systemctl");
    const nr = spawnSync("bash", nArgs, {
      cwd: mainRoot,
      encoding: "utf8",
      env: {
        ...process.env,
        AGENT_NIGHTLY_ROOT: mainRoot,
        AGENT_NIGHTLY_UNIT_DIR: unitDir,
        ...(skipSystemctl ? { AGENT_NIGHTLY_SKIP_SYSTEMCTL: "1" } : {}),
      },
    });
    if (nr.status !== 0) throw new Error(`setup-nightly.sh install failed: ${tailOut(nr.stderr || nr.stdout)}`);
    nightlyResult = { ok: true, unit: `agent-nightly-${slug}.timer` };
  }

  const verify = [
    `node scripts/qa/doctor-artifact.js --root ${mainRoot}`,
    `node scripts/heal.js run --root ${mainRoot}`,
    `node scripts/heal.js status --root ${mainRoot}`,
    `node scripts/heal.js sources --root ${mainRoot}`,
  ];
  const payload = {
    schema: "heal-init/1",
    root: mainRoot,
    slug,
    unit_dir: unitDir,
    policy_written: policyWritten,
    agent,
    units: writtenUnits,
    systemctl: systemctlStatus,
    nightly: nightlyResult,
    dry_run: !!args.dryRun,
    verify,
  };
  if (args.json) return { code: 0, out: JSON.stringify(payload, null, 2) };
  return {
    code: 0,
    out: [
      `heal init — ${slug} (${mainRoot})${args.dryRun ? " [dry-run]" : ""}`,
      `  policy:    ${policyInfo.file}${policyWritten ? " (written)" : " (kept)"}`,
      `  units:     ${unitDir}/${healUnit}.{service,timer}, ${doctorUnit}.{service,timer}`,
      `  systemctl: ${systemctlStatus}`,
      ...(nightlyResult ? [`  nightly:   ${nightlyResult.unit} installed`] : []),
      "  verify:",
      ...verify.map((v) => `    ${v}`),
    ].join("\n"),
  };
}

function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e && e.code === "EPERM";
  }
}

/* Non-overlapping run lock so overlapping 5-minute systemd triggers never race
 * on ledger/board writes. Stale locks from dead PIDs are reclaimed safely. */
function acquireRunLock(root, opts = {}) {
  const lockFile = path.join(store.storePaths(root, opts).dir, "run.lock");
  fs.mkdirSync(path.dirname(lockFile), { recursive: true });
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const fd = fs.openSync(lockFile, "wx");
      fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, at: new Date().toISOString() }) + "\n", "utf8");
      fs.closeSync(fd);
      return lockFile;
    } catch (e) {
      if (e.code !== "EEXIST") throw e;
      let existing = null;
      try {
        existing = JSON.parse(fs.readFileSync(lockFile, "utf8"));
      } catch (_) {
        existing = null;
      }
      if (existing && pidAlive(existing.pid)) {
        throw new Error(`another heal run/watch is active (pid ${existing.pid})`);
      }
      try {
        fs.unlinkSync(lockFile);
      } catch (_) {
        /* ignore race */
      }
    }
  }
  throw new Error("could not acquire heal run lock");
}

function releaseRunLock(lockFile) {
  if (!lockFile) return;
  try {
    fs.unlinkSync(lockFile);
  } catch (_) {
    /* ignore */
  }
}

module.exports = {
  repoSlug,
  renderHealUnits,
  initHealRepo,
  acquireRunLock,
  releaseRunLock,
};
