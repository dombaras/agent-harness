#!/usr/bin/env node
"use strict";
/*
 * F-080 — Self-healing loop closure E2E tests (real producers, zero fixture shortcuts).
 *
 * Proves the complete producer -> artifact -> reader -> ledger -> board -> status/report
 * pipeline using the real CLI scripts on temp git repositories:
 *   1. Real failing gate (`run-gates.js`) -> `gates/ledger.jsonl` -> `heal run` ->
 *      1 routed item + 1 `[heal:gate:<sig8>]` board row -> repeat updates `last_seen`
 *      without duplicating -> green gate rerun prevents replay -> `heal report` has
 *      `sample_count >= 1` and `top_driver` -> `heal pause` blocks subsequent polling.
 *   2. Real drift/doctor (`agent-harness init` + edited harness file -> `doctor-artifact.js`
 *      and `agent-harness doctor --write --json`) -> `doctor/latest.json` -> `heal watch`
 *      detects T0 `drift` signal.
 *   3. Real nightly (`nightly.js run`) -> `nightly/latest.json` -> `heal watch` detects
 *      failure; backdating nightly > 48h triggers `heal status` stale + `doctor` failure.
 *   4. `test:sources` (`check-heal-sources.js`) passes on truthful policy and fails on
 *      unimplemented source drift.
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
const GATES_CLI = path.join(ROOT, "templates", "scripts", "qa", "run-gates.js");
const DOCTOR_ARTIFACT_CLI = path.join(ROOT, "templates", "scripts", "qa", "doctor-artifact.js");
const SOURCES_CHECK_CLI = path.join(ROOT, "templates", "scripts", "qa", "check-heal-sources.js");
const NIGHTLY_CLI = path.join(ROOT, "templates", "scripts", "nightly.js");
const STORE = require("../templates/scripts/qa/heal-store.js");

function makeTempGitRepo(prefix = "heal-e2e-") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const git = (args) => {
    const r = spawnSync("git", args, { cwd: dir, encoding: "utf8" });
    assert.equal(r.status, 0, `git ${args.join(" ")} failed: ${r.stderr}`);
    return r;
  };
  git(["init"]);
  git(["config", "user.email", "heal-e2e@example.com"]);
  git(["config", "user.name", "Heal E2E"]);
  fs.writeFileSync(path.join(dir, "README.md"), "# temp\n");
  fs.copyFileSync(path.join(ROOT, "templates", "BACKLOG.md"), path.join(dir, "BACKLOG.md"));
  fs.mkdirSync(path.join(dir, "scripts"), { recursive: true });
  fs.copyFileSync(path.join(ROOT, "templates", "scripts", "backlog.js"), path.join(dir, "scripts", "backlog.js"));
  fs.mkdirSync(path.join(dir, "scripts", "qa"), { recursive: true });
  for (const mod of ["board-lib.js", "board-client.js", "board-sync.js", "lease-lib.js", "worktree-hygiene.js"]) {
    const src = path.join(ROOT, "templates", "scripts", "qa", mod);
    if (fs.existsSync(src)) fs.copyFileSync(src, path.join(dir, "scripts", "qa", mod));
  }
  fs.mkdirSync(path.join(dir, ".agents"), { recursive: true });
  fs.copyFileSync(path.join(ROOT, "templates", ".agents", "heal.json"), path.join(dir, ".agents", "heal.json"));
  fs.writeFileSync(
    path.join(dir, "package.json"),
    JSON.stringify({
      name: "heal-e2e-fixture",
      version: "0.0.1",
      scripts: {
        "lint:hooks": "node -e \"process.exit(0)\"",
        "test:quick": "node -e \"console.error('boom quick'); process.exit(1)\"",
      },
    }, null, 2)
  );
  git(["add", "."]);
  git(["commit", "-m", "seed"]);
  return {
    dir,
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}

function runNode(script, args, cwd, env = {}) {
  return spawnSync(process.execPath, [script, ...args], {
    cwd,
    encoding: "utf8",
    env: { ...process.env, AGENT_HARNESS_HEAL_DIR: "", AGENT_HARNESS_GATE_LEDGER: "", ...env },
  });
}

function boardSnapshot(repo) {
  const r = runNode(path.join(repo.dir, "scripts", "backlog.js"), ["list", "--all", "--json", "--root", repo.dir], repo.dir);
  assert.equal(r.status, 0, `backlog list failed: ${r.stderr || r.stdout}`);
  return JSON.parse(r.stdout);
}

test("E2E gate loop: real run-gates failure -> 1 routed item + 1 board row -> dedupe -> green clears replay -> pause blocks", () => {
  const repo = makeTempGitRepo("heal-e2e-gate-");
  try {
    // 1. Before any producer: unobserved, never healthy.
    const st0 = runNode(HEAL_CLI, ["status", "--json", "--root", repo.dir], repo.dir);
    assert.equal(st0.status, 1);
    const st0Json = JSON.parse(st0.stdout);
    assert.equal(st0Json.observed, false);
    assert.equal(st0Json.healthy, false);

    // 2. Run real run-gates.js with failing fake test:quick + passing lint:hooks.
    const g1 = runNode(GATES_CLI, ["--phase=quick", "--root", repo.dir], repo.dir);
    assert.equal(g1.status, 1);
    const ledgerPath = path.join(repo.dir, ".agents", "qa-runs", "gates", "ledger.jsonl");
    assert.ok(fs.existsSync(ledgerPath), "run-gates must write gates/ledger.jsonl");
    const ledgerLines = fs.readFileSync(ledgerPath, "utf8").trim().split(/\r?\n/);
    assert.equal(ledgerLines.length, 1);
    const ev1 = JSON.parse(ledgerLines[0]);
    assert.equal(ev1.phase, "quick");
    assert.equal(ev1.result, "fail");

    // 3. Run real heal.js run -> 1 signal, 1 new item, 1 board row, samples written.
    const r1 = runNode(HEAL_CLI, ["run", "--json", "--root", repo.dir], repo.dir);
    assert.equal(r1.status, 0, r1.stderr || r1.stdout);
    const out1 = JSON.parse(r1.stdout);
    assert.equal(out1.signals_detected, 1);
    assert.equal(out1.signals_new, 1);
    assert.equal(out1.board_rows, 1);
    assert.ok(out1.samples_written >= 1, JSON.stringify(out1));

    const state1 = STORE.readState(repo.dir);
    assert.equal(state1.items.length, 1);
    const sig8 = state1.items[0].sig8;
    const backlog1 = fs.readFileSync(path.join(repo.dir, "BACKLOG.md"), "utf8");
    assert.equal(backlog1.split(`[heal:gate:${sig8}]`).length - 1, 1);

    const st1 = JSON.parse(runNode(HEAL_CLI, ["status", "--json", "--root", repo.dir], repo.dir).stdout);
    assert.equal(st1.observed, true);
    assert.equal(st1.open, 1);
    assert.equal(st1.healthy, false);

    // 4. Repeat the exact same gate failure -> last_seen/occurrences updates, no second board row.
    const g2 = runNode(GATES_CLI, ["--phase=quick", "--root", repo.dir], repo.dir);
    assert.equal(g2.status, 1);
    const r2 = JSON.parse(runNode(HEAL_CLI, ["run", "--json", "--root", repo.dir], repo.dir).stdout);
    assert.equal(r2.signals_detected, 1);
    assert.equal(r2.signals_new, 0);
    assert.equal(r2.board_rows, 0);
    const state2 = STORE.readState(repo.dir);
    assert.equal(state2.items.length, 1);
    assert.equal(state2.items[0].occurrences, 2);
    const backlog2 = fs.readFileSync(path.join(repo.dir, "BACKLOG.md"), "utf8");
    assert.equal(backlog2.split(`[heal:gate:${sig8}]`).length - 1, 1);

    // 5. Fix test:quick and rerun real run-gates.js -> green prevents replay.
    const pkg = JSON.parse(fs.readFileSync(path.join(repo.dir, "package.json"), "utf8"));
    pkg.scripts["test:quick"] = "node -e \"process.exit(0)\"";
    fs.writeFileSync(path.join(repo.dir, "package.json"), JSON.stringify(pkg, null, 2));
    const g3 = runNode(GATES_CLI, ["--phase=quick", "--root", repo.dir], repo.dir);
    assert.equal(g3.status, 0);
    const r3 = JSON.parse(runNode(HEAL_CLI, ["run", "--json", "--root", repo.dir], repo.dir).stdout);
    assert.equal(r3.signals_detected, 0, "green rerun must prevent replay of old gate failure");
    assert.equal(r3.signals_resolved, 1, "green rerun must resolve the stale routed item");
    const state3 = STORE.readState(repo.dir);
    assert.equal(state3.items.length, 1, "resolving must close, not duplicate, the item");
    assert.equal(state3.items[0].state, "closed");
    const st3 = JSON.parse(runNode(HEAL_CLI, ["status", "--json", "--root", repo.dir], repo.dir).stdout);
    assert.equal(st3.open, 0, "a closed item must not count as open");
    const marker = `[heal:gate:${sig8}]`;
    const board3 = boardSnapshot(repo);
    assert.equal(r3.board_resolved, 1, "a resolved item must archive its tracked row");
    assert.equal(board3.open.filter((r) => r.task.includes(marker)).length, 0, "the open row is gone");
    assert.equal(board3.archive.filter((r) => r.task.includes(marker)).length, 1, "the row is archived, never deleted");
    assert.match(fs.readFileSync(path.join(repo.dir, "BACKLOG.md"), "utf8"), /resolved: gate:quick passed at/);

    // 5b. Same failure recurs -> the same item reopens (no duplicate board row).
    pkg.scripts["test:quick"] = "node -e \"console.error('boom quick'); process.exit(1)\"";
    fs.writeFileSync(path.join(repo.dir, "package.json"), JSON.stringify(pkg, null, 2));
    assert.equal(runNode(GATES_CLI, ["--phase=quick", "--root", repo.dir], repo.dir).status, 1);
    const r4 = JSON.parse(runNode(HEAL_CLI, ["run", "--json", "--root", repo.dir], repo.dir).stdout);
    assert.equal(r4.signals_new, 0, "a recurrence keeps the same signature/item");
    assert.equal(r4.signals_resolved, 0);
    const state4 = STORE.readState(repo.dir);
    assert.equal(state4.items.length, 1);
    assert.equal(state4.items[0].state, "classified", "a recurrence reopens the closed item");
    assert.equal(state4.items[0].occurrences, 3);
    const board4 = boardSnapshot(repo);
    assert.equal(board4.open.filter((r) => r.task.includes(marker)).length, 1, "a recurrence reopens the same row");
    assert.equal(board4.archive.filter((r) => r.task.includes(marker)).length, 0, "no duplicate row");

    // 6. Report has sample_count >= 1; after adding a baseline sample, top_driver is non-null.
    const rep1 = JSON.parse(runNode(HEAL_CLI, ["report", "--json", "--no-write", "--root", repo.dir], repo.dir).stdout);
    assert.ok(rep1.sample_count >= 1);
    STORE.recordSample(
      repo.dir,
      { name: "gate_pass_rate", value: 0.8, source: "gate", unit: "ratio", at: new Date(Date.now() - 15 * 86400 * 1000).toISOString() },
      { dedupe: false }
    );
    const rep2 = JSON.parse(runNode(HEAL_CLI, ["report", "--json", "--no-write", "--root", repo.dir], repo.dir).stdout);
    assert.ok(rep2.top_driver != null, "top_driver should be populated once baseline + current samples exist");

    // 7. Pause kill switch + new failure -> watch refuses with exit 2 and creates 0 new items.
    assert.equal(runNode(HEAL_CLI, ["pause", "--root", repo.dir], repo.dir).status, 0);
    pkg.scripts["test:quick"] = "node -e \"console.error('new failure'); process.exit(1)\"";
    fs.writeFileSync(path.join(repo.dir, "package.json"), JSON.stringify(pkg, null, 2));
    assert.equal(runNode(GATES_CLI, ["--phase=quick", "--root", repo.dir], repo.dir).status, 1);
    const wPaused = runNode(HEAL_CLI, ["watch", "--once", "--root", repo.dir], repo.dir);
    assert.equal(wPaused.status, 2);
    assert.equal(STORE.readState(repo.dir).items.length, 1);
  } finally {
    repo.cleanup();
  }
});

test("E2E doctor/drift producer: real init + harness drift -> doctor/latest.json -> heal watch detects T0 drift", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "heal-e2e-drift-"));
  const unitDir = path.join(dir, "systemd-units");
  try {
    spawnSync("git", ["init"], { cwd: dir, encoding: "utf8" });
    spawnSync("git", ["config", "user.email", "heal@example.com"], { cwd: dir });
    spawnSync("git", ["config", "user.name", "Heal"], { cwd: dir });
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "drift-app", version: "1.0.0" }, null, 2));
    const initRes = runNode(BIN_CLI, ["init", "--target", dir, "--name", "drift-app", "--domain", "app", "--yes", "--no-commit", "--no-push"], dir);
    assert.equal(initRes.status, 0, initRes.stderr || initRes.stdout);

    // Induce real drift in a harness-owned file.
    const targetFile = path.join(dir, "scripts", "qa", "where.js");
    fs.appendFileSync(targetFile, "\n// intentional local drift\n");

    const docArt = runNode(DOCTOR_ARTIFACT_CLI, ["--root", dir, "--unit-dir", unitDir, "--json"], dir);
    assert.equal(docArt.status, 1);
    const docJson = JSON.parse(docArt.stdout);
    assert.ok(docJson.drift >= 1);
    assert.ok(docJson.drifted_files.includes("scripts/qa/where.js"));
    assert.ok(fs.existsSync(path.join(dir, ".agents", "qa-runs", "doctor", "latest.json")));

    const watch = runNode(HEAL_CLI, ["watch", "--once", "--json", "--no-board", "--root", dir], dir);
    assert.equal(watch.status, 1, watch.stderr);
    const wJson = JSON.parse(watch.stdout);
    const driftItem = wJson.events[0].items.find((it) => it.kind === "drift");
    assert.ok(driftItem, JSON.stringify(wJson));
    assert.equal(driftItem.tier, "T0");
    assert.equal(driftItem.playbook, "resync");

    // bin/agent-harness.js doctor --json --write also writes the artifact cleanly.
    const cliDoc = runNode(BIN_CLI, ["doctor", "--target", dir, "--unit-dir", unitDir, "--json", "--write"], dir);
    const cliPayload = JSON.parse(cliDoc.stdout);
    assert.equal(cliPayload.schema, "doctor-latest/1");
    assert.ok(cliPayload.drift >= 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("E2E nightly producer & staleness: real nightly run -> signal; backdated nightly -> status stale + doctor fail", () => {
  const repo = makeTempGitRepo("heal-e2e-nightly-");
  const unitDir = path.join(repo.dir, "units");
  try {
    fs.copyFileSync(path.join(ROOT, "templates", "scripts", "nightly.js"), path.join(repo.dir, "scripts", "nightly.js"));
    fs.writeFileSync(
      path.join(repo.dir, ".agents", "nightly.json"),
      JSON.stringify({
        schema: "nightly/1",
        fileBacklog: false,
        phases: [
          {
            name: "smoke",
            kind: "gate",
            script: "test:quick",
            heavy: false,
            timeoutMin: 5,
          },
        ],
      }, null, 2)
    );
    const nRun = runNode(NIGHTLY_CLI, ["run", "--root", repo.dir, "--no-board"], repo.dir);
    assert.equal(nRun.status, 1);
    const latestPath = path.join(repo.dir, ".agents", "qa-runs", "nightly", "latest.json");
    assert.ok(fs.existsSync(latestPath));

    // Regression: the fresh artifact's `stamp` is a non-ISO run id
    // (`YYYY-MM-DDTHHMM`); the doctor must still read a valid timestamp from
    // `finishedAt`/`startedAt` instead of falsely reporting "missing valid
    // timestamp" (it used to take the first truthy field, not the first
    // parseable one).
    const freshDoc = JSON.parse(fs.readFileSync(latestPath, "utf8"));
    assert.match(freshDoc.stamp, /^\d{4}-\d{2}-\d{2}T\d{4}$/, "stamp is the non-ISO run id this test guards");
    const freshDoctor = runNode(DOCTOR_ARTIFACT_CLI, ["--root", repo.dir, "--unit-dir", unitDir, "--json"], repo.dir);
    const freshJson = JSON.parse(freshDoctor.stdout);
    const lastNightly = freshJson.checks.find((c) => c.label === "last nightly");
    assert.ok(lastNightly, JSON.stringify(freshJson.checks));
    assert.equal(lastNightly.level, "ok", `fresh nightly must be observed as ok, got: ${lastNightly.detail}`);

    const watch = runNode(HEAL_CLI, ["watch", "--once", "--json", "--no-board", "--root", repo.dir], repo.dir);
    assert.equal(watch.status, 1);
    const items = JSON.parse(watch.stdout).events[0].items;
    assert.ok(items.some((it) => it.source === "nightly"));

    // Backdate nightly/latest.json > 48h -> status reports stale, doctor fails when heal active.
    // Backdate the real ISO timestamp fields the doctor reads (finishedAt/startedAt);
    // `stamp` is a non-ISO run id and is deliberately ignored for freshness.
    const doc = JSON.parse(fs.readFileSync(latestPath, "utf8"));
    const old = new Date(Date.now() - 72 * 3600 * 1000).toISOString();
    doc.finishedAt = old;
    doc.startedAt = old;
    doc.failures = [];
    doc.verdict = "pass";
    fs.writeFileSync(latestPath, JSON.stringify(doc, null, 2));

    const st = runNode(HEAL_CLI, ["status", "--json", "--root", repo.dir], repo.dir);
    assert.equal(st.status, 1);
    const stJson = JSON.parse(st.stdout);
    assert.ok(stJson.stale_sources.includes("nightly"));
    assert.equal(stJson.healthy, false);

    const docArt = runNode(DOCTOR_ARTIFACT_CLI, ["--root", repo.dir, "--unit-dir", unitDir, "--json"], repo.dir);
    assert.equal(docArt.status, 1);
    const docJson = JSON.parse(docArt.stdout);
    assert.equal(docJson.ok, false);
    assert.ok(docJson.checks.some((c) => c.level === "fail" && c.label === "last nightly"));
  } finally {
    repo.cleanup();
  }
});

function makeSourcesFixture(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  fs.mkdirSync(path.join(dir, ".agents"), { recursive: true });
  fs.writeFileSync(
    path.join(dir, ".agents", "heal.json"),
    JSON.stringify({ schema: "heal/1", mode: "observe", sources: ["gate"] })
  );
  fs.mkdirSync(path.join(dir, "templates", "scripts", "qa"), { recursive: true });
  fs.writeFileSync(path.join(dir, "templates", "scripts", "qa", "run-gates.js"), "// producer\n");
  for (const sub of ["templates/scripts/qa/vendor", "scripts/qa/vendor"]) {
    fs.mkdirSync(path.join(dir, sub), { recursive: true });
    for (const name of ["zod.cjs", "picomatch.cjs"]) {
      fs.writeFileSync(path.join(dir, sub, name), `// ${name}\n`);
    }
  }
  return dir;
}

test("test:sources vendor check skips rebuild when esbuild is absent but keeps parity checks (F-186)", () => {
  const dir = makeSourcesFixture("heal-sources-no-esbuild-");
  try {
    const marker = path.join(dir, "builder-ran");
    fs.mkdirSync(path.join(dir, "tools"), { recursive: true });
    fs.writeFileSync(
      path.join(dir, "tools", "build-vendor.mjs"),
      `import fs from "node:fs";\nfs.writeFileSync(${JSON.stringify(marker)}, "ran");\nprocess.exit(1);\n`
    );
    const ok = runNode(SOURCES_CHECK_CLI, ["--root", dir, "--json"], dir);
    assert.equal(ok.status, 0, ok.stdout + ok.stderr);
    assert.equal(JSON.parse(ok.stdout).ok, true);
    assert.equal(fs.existsSync(marker), false, "build-vendor --check must not run without esbuild");

    fs.writeFileSync(path.join(dir, "scripts", "qa", "vendor", "zod.cjs"), "// drifted\n");
    const drifted = runNode(SOURCES_CHECK_CLI, ["--root", dir, "--json"], dir);
    assert.equal(drifted.status, 1, drifted.stdout);
    assert.equal(JSON.parse(drifted.stdout).ok, false);
    assert.match(drifted.stdout, /not byte-identical/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("test:sources vendor rebuild check stays strict when esbuild resolves (F-186)", () => {
  const dir = makeSourcesFixture("heal-sources-esbuild-");
  try {
    fs.mkdirSync(path.join(dir, "node_modules", "esbuild"), { recursive: true });
    fs.writeFileSync(
      path.join(dir, "node_modules", "esbuild", "package.json"),
      JSON.stringify({ name: "esbuild", version: "0.0.0", main: "index.js" })
    );
    fs.writeFileSync(path.join(dir, "node_modules", "esbuild", "index.js"), "module.exports = {};\n");
    fs.mkdirSync(path.join(dir, "tools"), { recursive: true });
    fs.writeFileSync(
      path.join(dir, "tools", "build-vendor.mjs"),
      `console.error("bundle drifted");\nprocess.exit(1);\n`
    );
    const fail = runNode(SOURCES_CHECK_CLI, ["--root", dir, "--json"], dir);
    assert.equal(fail.status, 1, fail.stdout);
    assert.equal(JSON.parse(fail.stdout).ok, false);
    assert.match(fail.stdout, /build-vendor --check failed/);
    assert.match(fail.stdout, /bundle drifted/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("test:sources gate passes on truthful policy and fails when unimplemented source is declared", () => {
  const pass = runNode(SOURCES_CHECK_CLI, ["--root", ROOT, "--json"], ROOT);
  assert.equal(pass.status, 0, pass.stdout);
  assert.equal(JSON.parse(pass.stdout).ok, true);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "heal-sources-fail-"));
  try {
    fs.mkdirSync(path.join(tmp, ".agents"), { recursive: true });
    fs.writeFileSync(
      path.join(tmp, ".agents", "heal.json"),
      JSON.stringify({ schema: "heal/1", mode: "observe", sources: ["gate", "ci"] })
    );
    const fail = runNode(SOURCES_CHECK_CLI, ["--root", tmp, "--json"], tmp);
    assert.equal(fail.status, 1);
    assert.equal(JSON.parse(fail.stdout).ok, false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
