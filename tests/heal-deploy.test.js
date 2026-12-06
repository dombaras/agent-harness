#!/usr/bin/env node
"use strict";
/*
 * F-080 — Self-healing deployment & multi-repo isolation tests (Phases C & E).
 *
 * Pins:
 *   1. `heal init --no-systemctl --with-nightly` installs repo-scoped systemd
 *      units (`agent-heal-<slug>`, `agent-doctor-<slug>`, `agent-nightly-<slug>`)
 *      with Type=oneshot, OnUnitActiveSec=5min, RandomizedDelaySec, and
 *      `heal.js run --root <repo>`;
 *   2. reinstalling `heal init` is idempotent;
 *   3. two repos stay completely isolated (repo A's run never writes into repo B);
 *   4. every F-080 template file matches its deployed copy byte-for-byte.
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const ROOT = path.join(__dirname, "..");
const BIN_CLI = path.join(ROOT, "bin", "agent-harness.js");
const HEAL_CLI = path.join(ROOT, "templates", "scripts", "heal.js");
const DOCTOR_ARTIFACT_CLI = path.join(ROOT, "templates", "scripts", "qa", "doctor-artifact.js");

function initTargetRepo(parent, name) {
  const dir = path.join(parent, name);
  fs.mkdirSync(dir, { recursive: true });
  spawnSync("git", ["init"], { cwd: dir, encoding: "utf8" });
  spawnSync("git", ["config", "user.email", "deploy@example.com"], { cwd: dir });
  spawnSync("git", ["config", "user.name", "Deploy"], { cwd: dir });
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name, version: "1.0.0" }, null, 2));
  const res = spawnSync(
    process.execPath,
    [BIN_CLI, "init", "--target", dir, "--name", name, "--domain", "app", "--yes", "--no-commit", "--no-push"],
    { cwd: dir, encoding: "utf8" }
  );
  assert.equal(res.status, 0, res.stderr || res.stdout);
  return dir;
}

test("heal init installs idempotent per-repo systemd units and isolates two repos", () => {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "heal-deploy-"));
  const unitDir = path.join(work, "units");
  try {
    const repoA = initTargetRepo(work, "alpha-app");
    const repoB = initTargetRepo(work, "beta-app");

    // 1. Install heal + doctor + nightly units for both repos without touching host systemd.
    for (const repo of [repoA, repoB]) {
      const r1 = spawnSync(
        process.execPath,
        [HEAL_CLI, "init", "--root", repo, "--unit-dir", unitDir, "--with-nightly", "--no-systemctl", "--json"],
        { cwd: repo, encoding: "utf8" }
      );
      assert.equal(r1.status, 0, r1.stderr || r1.stdout);
      // Idempotent reinstall succeeds cleanly.
      const r2 = spawnSync(
        process.execPath,
        [HEAL_CLI, "init", "--root", repo, "--unit-dir", unitDir, "--with-nightly", "--no-systemctl", "--force", "--json"],
        { cwd: repo, encoding: "utf8" }
      );
      assert.equal(r2.status, 0, r2.stderr || r2.stdout);
    }

    // 2. Assert unit contents for both slugs.
    for (const [slug, repo] of [["alpha-app", repoA], ["beta-app", repoB]]) {
      const healSvc = fs.readFileSync(path.join(unitDir, `agent-heal-${slug}.service`), "utf8");
      const healTimer = fs.readFileSync(path.join(unitDir, `agent-heal-${slug}.timer`), "utf8");
      const docSvc = fs.readFileSync(path.join(unitDir, `agent-doctor-${slug}.service`), "utf8");
      const docTimer = fs.readFileSync(path.join(unitDir, `agent-doctor-${slug}.timer`), "utf8");
      const nightSvc = fs.readFileSync(path.join(unitDir, `agent-nightly-${slug}.service`), "utf8");
      const nightTimer = fs.readFileSync(path.join(unitDir, `agent-nightly-${slug}.timer`), "utf8");

      assert.match(healSvc, /Type=oneshot/);
      assert.match(healSvc, new RegExp(`heal\\.js run --root ${repo.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
      assert.match(healSvc, /--agent (auto|opencode|agy)/);
      assert.match(healSvc, /--refresh-sources/, "the timer refreshes the enabled CI/UAT producers");
      assert.match(healTimer, /OnUnitActiveSec=5min/);
      assert.match(healTimer, /RandomizedDelaySec=30s/);
      assert.match(docSvc, /doctor-artifact\.js --root /);
      assert.match(docTimer, /OnUnitActiveSec=6h/);
      assert.match(nightSvc, /nightly\.js run --root /);
      assert.match(nightTimer, /Persistent=true/);
      // F-113: a scheduled unit has no login PATH, so every timer pins one that
      // reaches the node/npm bin dir (the nightly failure was `npm: not found`).
      for (const svc of [healSvc, docSvc, nightSvc]) {
        const line = svc.split("\n").find((l) => l.startsWith("Environment=PATH="));
        assert.ok(line, `unit must pin PATH:\n${svc}`);
        const unitPath = line.slice("Environment=PATH=".length);
        assert.ok(unitPath.split(":").includes("/usr/bin"), `PATH must keep system dirs: ${unitPath}`);
        const probe = spawnSync("bash", ["-c", "command -v npm"], { env: { PATH: unitPath }, encoding: "utf8" });
        assert.strictEqual(probe.status, 0, `npm must resolve under the unit PATH: ${unitPath}`);
      }
    }

    // 3. Run doctor-artifact + heal run in repoA only; repoA becomes observed while repoB stays unobserved.
    fs.mkdirSync(path.join(repoA, ".agents", "qa-runs", "nightly"), { recursive: true });
    fs.writeFileSync(
      path.join(repoA, ".agents", "qa-runs", "nightly", "latest.json"),
      JSON.stringify({ stamp: new Date().toISOString(), ok: true, verdict: "pass" })
    );
    const docA = spawnSync(
      process.execPath,
      [DOCTOR_ARTIFACT_CLI, "--root", repoA, "--unit-dir", unitDir, "--json"],
      { cwd: repoA, encoding: "utf8" }
    );
    assert.equal(docA.status, 0, docA.stdout);

    const runA = spawnSync(
      process.execPath,
      [path.join(repoA, "scripts", "heal.js"), "run", "--root", repoA, "--json"],
      { cwd: repoA, encoding: "utf8", env: { ...process.env, AGENT_HARNESS_HEAL_DIR: "" } }
    );
    assert.equal(runA.status, 0, runA.stderr || runA.stdout);

    const stA = JSON.parse(
      spawnSync(process.execPath, [path.join(repoA, "scripts", "heal.js"), "status", "--root", repoA, "--json"], {
        cwd: repoA,
        encoding: "utf8",
        env: { ...process.env, AGENT_HARNESS_HEAL_DIR: "" },
      }).stdout
    );
    const stB = JSON.parse(
      spawnSync(process.execPath, [path.join(repoB, "scripts", "heal.js"), "status", "--root", repoB, "--json"], {
        cwd: repoB,
        encoding: "utf8",
        env: { ...process.env, AGENT_HARNESS_HEAL_DIR: "" },
      }).stdout
    );
    assert.equal(stA.observed, true);
    assert.equal(stB.observed, false, "repoA activity must never leak into repoB");
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
});

test("template-vs-deployed F-080 files match byte-for-byte", () => {
  const pairs = [
    ["templates/scripts/heal.js", "scripts/heal.js"],
    ["templates/scripts/orient.js", "scripts/orient.js"],
    ["templates/scripts/setup-nightly.sh", "scripts/setup-nightly.sh"],
    ["templates/scripts/qa/heal-lib.js", "scripts/qa/heal-lib.js"],
    ["templates/scripts/qa/heal-sources.js", "scripts/qa/heal-sources.js"],
    ["templates/scripts/qa/heal-init.js", "scripts/qa/heal-init.js"],
    ["templates/scripts/qa/run-gates.js", "scripts/qa/run-gates.js"],
    ["templates/scripts/qa/doctor-artifact.js", "scripts/qa/doctor-artifact.js"],
    ["templates/scripts/qa/check-heal-sources.js", "scripts/qa/check-heal-sources.js"],
    ["templates/.agents/heal.json", ".agents/heal.json"],
  ];
  for (const [tmplRel, depRel] of pairs) {
    const a = fs.readFileSync(path.join(ROOT, tmplRel), "utf8");
    const b = fs.readFileSync(path.join(ROOT, depRel), "utf8");
    assert.equal(a, b, `${tmplRel} differs from ${depRel}`);
  }
});
