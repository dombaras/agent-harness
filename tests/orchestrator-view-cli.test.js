"use strict";
/* F-133 — `orchestrator view` end-to-end: model shape, read-only guarantee,
 * unreadable-board discrimination and the bounded --watch refresh. */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn, spawnSync } = require("child_process");

const ROOT = path.join(__dirname, "..");
const CLI = path.join(ROOT, "templates", "scripts", "orchestrator.js");
const store = require(path.join(ROOT, "templates", "scripts", "qa", "orchestrator-store"));

function repo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orch-view-"));
  const git = (args) => spawnSync("git", args, { cwd: dir, encoding: "utf8" });
  git(["init", "-q"]);
  git(["config", "user.email", "test@example.com"]);
  git(["config", "user.name", "test"]);
  fs.writeFileSync(path.join(dir, "README.md"), "# test\n");
  fs.writeFileSync(path.join(dir, ".gitignore"), ".agents/\n.serve/\nscripts/backlog.js\n");
  git(["add", "."]);
  git(["commit", "-qm", "init"]);
  return dir;
}

function boardScript(dir, source) {
  fs.mkdirSync(path.join(dir, "scripts"), { recursive: true });
  fs.writeFileSync(path.join(dir, "scripts", "backlog.js"), source);
}

function boardFixture(dir) {
  boardScript(
    dir,
    'console.log(JSON.stringify({ queued: [{ id: "F-1", priority: "P2", lane: "parallel-orchestration", status: "queued" }] }));\n'
  );
}

function run(cwd, args) {
  return spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: "utf8", timeout: 20000 });
}

function paths(dir) {
  const base = path.join(dir, ".serve", "orchestrator");
  return { state: path.join(base, "state.json"), events: path.join(base, "events.jsonl") };
}

test("view --json returns the station board model", () => {
  const dir = repo();
  boardFixture(dir);
  store.createJob(dir, { feature: "F-9", phase: "design", state: "queued", risk: "high" });
  const r = run(dir, ["view", "--json"]);
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.equal(typeof out.refreshedAt, "number");
  assert.deepEqual(out.stations.map((s) => s.key), ["intake", "design", "implement", "verify", "land", "deploy"]);
  assert.ok(Array.isArray(out.attention));
  assert.equal(out.health.window, "7d");
  assert.equal(out.health.windowMs, 7 * 24 * 60 * 60 * 1000);
  for (const key of ["sampleSize", "throughput", "medianCycleMs", "retries", "failures", "cost"]) {
    assert.ok(key in out.health, `health.${key}`);
  }
  assert.deepEqual(Object.keys(out.sources).sort(), ["board", "cost", "events", "journal"]);
  assert.equal(out.empty, false);
  assert.equal(out.stations.find((s) => s.key === "intake").items[0].feature, "F-1");
});

test("view on a fresh repo writes no state or journal", () => {
  const dir = repo();
  const r = run(dir, ["view", "--json"]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(fs.existsSync(paths(dir).state), false);
  assert.equal(fs.existsSync(paths(dir).events), false);
});

test("view leaves a seeded state and journal byte-identical", () => {
  const dir = repo();
  boardFixture(dir);
  store.createJob(dir, { feature: "F-2", phase: "implement", state: "queued" });
  store.transitionJob(dir, "F-2-implement", "admitted");
  const before = {
    state: fs.readFileSync(paths(dir).state, "utf8"),
    events: fs.readFileSync(paths(dir).events, "utf8"),
  };
  const r = run(dir, ["view", "--json"]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(fs.readFileSync(paths(dir).state, "utf8"), before.state);
  assert.equal(fs.readFileSync(paths(dir).events, "utf8"), before.events);
});

test("an unreadable board is an error source, not an empty factory", () => {
  const dir = repo();
  boardScript(dir, 'console.log("not json at all");\n');
  const json = run(dir, ["view", "--json"]);
  assert.equal(json.status, 0, json.stderr);
  assert.equal(JSON.parse(json.stdout).sources.board, "error");
  const text = run(dir, ["view"]);
  assert.equal(text.status, 0, text.stderr);
  assert.match(text.stdout, /board/);
  assert.match(text.stdout, /retry:/);
  assert.match(text.stdout, /stale/i);
});

test("--watch re-emits within 5s and reflects a new job", async () => {
  const dir = repo();
  boardFixture(dir);
  const child = spawn(process.execPath, [CLI, "view", "--watch", "--json"], { cwd: dir });
  const models = [];
  let buffer = "";
  let wake = null;
  child.stdout.on("data", (chunk) => {
    buffer += chunk.toString();
    let idx;
    while ((idx = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, idx).trim();
      buffer = buffer.slice(idx + 1);
      if (line) models.push(JSON.parse(line));
    }
    if (wake) wake();
  });
  const next = (from, deadline) =>
    new Promise((resolve, reject) => {
      const check = () => {
        if (models.length > from) return resolve(models[from]);
        if (Date.now() > deadline) return reject(new Error(`watch emitted ${models.length} model(s) by deadline`));
        wake = () => {
          wake = null;
          check();
        };
      };
      check();
    });

  try {
    const startedAt = Date.now();
    await next(0, startedAt + 6000);
    store.createJob(dir, { feature: "F-77", phase: "implement", state: "queued" });
    const second = await next(1, startedAt + 6000);
    const elapsed = Date.now() - startedAt;
    assert.ok(models.length >= 2);
    assert.ok(elapsed <= 5000 + 1000, `refresh took ${elapsed}ms`);
    const features = second.stations.flatMap((s) => s.items.map((i) => i.feature));
    assert.ok(features.includes("F-77"), `F-77 missing from ${JSON.stringify(features)}`);
  } finally {
    child.kill("SIGKILL");
    await new Promise((resolve) => child.on("exit", resolve));
  }
});

test("two runs over an unchanged fixture are deterministic", () => {
  const dir = repo();
  boardFixture(dir);
  store.createJob(dir, { feature: "F-3", phase: "verify", state: "ready" });
  const strip = (out) => {
    const { refreshedAt, ...rest } = out;
    return rest;
  };
  const first = JSON.parse(run(dir, ["view", "--json"]).stdout);
  const second = JSON.parse(run(dir, ["view", "--json"]).stdout);
  assert.deepEqual(strip(first), strip(second));
});
