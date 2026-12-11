// test-wiring-waived: executed by services/board package.json "test" (tsx --test src/lib/*.test.ts)
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { readTestingHealth, TESTING_LAYERS, type TestingLayer } from "./testing-health";

/** `process.env` is typed read-only; this alias keeps the test's env juggling typed. */
const env = process.env as Record<string, string | undefined>;

/**
 * F-295 progression — the Testing-health reader is a hermetic, DB-free server
 * module. Each test runs it against a temp fixture cwd so the independent oracle
 * is the fixture's own values, then restores cwd + env and removes the temp dir.
 */

const NIGHTLY_FIXTURE = {
  verdict: "fail",
  startedAt: "2026-01-01T00:00:00.000Z",
  finishedAt: "2026-01-01T00:05:00.000Z",
  phases: [
    { name: "static-unit", status: "pass", ms: 100 },
    { name: "api", status: "fail", ms: 200 },
    { name: "routes", status: "pass", ms: 300 },
    { name: "web-e2e", status: "pass", ms: 400 },
  ],
  failures: [{ flow: "api", phase: "api", signature: "sig-api", reason: "boom" }],
};

const MOBILE_FIXTURE = {
  startedAt: "2026-01-02T00:00:00.000Z",
  finishedAt: "2026-01-02T00:10:00.000Z",
  matrixDurationMs: 600000,
  flows: [
    { name: "login", status: "fail", reason: "stuck on auth" },
    { name: "browse", status: "pass" },
  ],
};

type TempFile = string | Record<string, unknown>;

async function withTempRoot(files: Record<string, TempFile>, run: () => Promise<void>): Promise<void> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "f295-"));
  const prevCwd = process.cwd();
  const prevNodeEnv = env.NODE_ENV;
  const prevVercel = env.VERCEL;
  const prevLocalConsole = env.BOARD_CONSOLE_LOCAL;
  try {
    for (const [rel, content] of Object.entries(files)) {
      const full = path.join(dir, rel);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, typeof content === "string" ? content : JSON.stringify(content));
    }
    process.chdir(dir);
    await run();
  } finally {
    process.chdir(prevCwd);
    if (prevNodeEnv === undefined) delete env.NODE_ENV;
    else env.NODE_ENV = prevNodeEnv;
    if (prevVercel === undefined) delete env.VERCEL;
    else env.VERCEL = prevVercel;
    if (prevLocalConsole === undefined) delete env.BOARD_CONSOLE_LOCAL;
    else env.BOARD_CONSOLE_LOCAL = prevLocalConsole;
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test("F-295: development snapshot separates running-now from last state per layer", async () => {
  await withTempRoot(
    {
      ".agents/qa-runs/nightly/latest.json": NIGHTLY_FIXTURE,
      ".serve/app-dev.pid": { pid: process.pid, name: "app-dev", cmd: "next dev" },
      ".serve/stale.pid": { pid: 2147480000, name: "nightly" },
      ".serve/mobile-e2e-last-run.json": MOBILE_FIXTURE,
    },
    async () => {
      env.NODE_ENV = "development";
      delete env.VERCEL;

      const res = await readTestingHealth();
      assert.equal(res.environment, "development");
      assert.equal(res.localArtifactsAvailable, true);
      assert.equal(res.limitation, null);
      assert.equal(res.summary.layersTotal, TESTING_LAYERS.length);

      const byLayer: Record<string, TestingLayer> = Object.fromEntries(
        res.layers.map((layer) => [layer.layer, layer]),
      );

      assert.equal(byLayer["static-unit"].last.verdict, "pass");
      assert.equal(byLayer.api.last.verdict, "fail");
      assert.equal(byLayer.api.last.failures.length, 1);
      assert.equal(byLayer.api.last.failures[0].signature, "sig-api");
      assert.equal(byLayer["web-e2e"].last.verdict, "pass");

      assert.equal(byLayer.api.running.active, true);
      assert.equal(byLayer.routes.running.active, true);
      assert.equal(byLayer["static-unit"].running.active, false);

      assert.equal(byLayer["device-e2e"].last.verdict, "fail");
      assert.equal(byLayer["device-e2e"].last.failures.length, 1);
      assert.equal(byLayer["device-e2e"].last.failures[0].name, "login");

      assert.equal(res.summary.lastFailCount, 2);
      assert.ok(res.summary.attention.includes("api"));
      assert.ok(res.summary.attention.includes("device-e2e"));
    },
  );
});

test("F-295: deployed guard returns an explicit limitation and fabricates nothing", async () => {
  await withTempRoot({}, async () => {
    env.NODE_ENV = "production";
    delete env.VERCEL;
    delete env.BOARD_CONSOLE_LOCAL;

    const res = await readTestingHealth();
    assert.equal(res.environment, "deployed");
    assert.equal(res.localArtifactsAvailable, false);
    assert.equal(res.limitation?.code, "local-telemetry-unavailable");
    assert.equal(res.summary.layersWithData, 0);
    for (const layer of res.layers) {
      assert.equal(layer.last.verdict, "unknown");
      assert.equal(layer.running.active, false);
    }
  });
});

test("F-136: BOARD_CONSOLE_LOCAL lets a production local console read testing telemetry", async () => {
  await withTempRoot({ ".agents/qa-runs/nightly/latest.json": NIGHTLY_FIXTURE }, async () => {
    env.NODE_ENV = "production";
    env.BOARD_CONSOLE_LOCAL = "1";
    delete env.VERCEL;

    const res = await readTestingHealth();
    assert.equal(res.environment, "development");
    assert.equal(res.localArtifactsAvailable, true);
    assert.equal(res.limitation, null);
    assert.ok(res.summary.layersWithData > 0);
  });
});

test("F-295: VERCEL degrades even when NODE_ENV=development", async () => {
  await withTempRoot({ ".agents/qa-runs/nightly/latest.json": NIGHTLY_FIXTURE }, async () => {
    env.NODE_ENV = "development";
    env.VERCEL = "1";
    env.BOARD_CONSOLE_LOCAL = "1";

    const res = await readTestingHealth();
    assert.equal(res.environment, "deployed");
    assert.equal(res.localArtifactsAvailable, false);
  });
});

test("F-295: a malformed artifact degrades to unknown without throwing", async () => {
  await withTempRoot({ ".agents/qa-runs/nightly/latest.json": "{ not json" }, async () => {
    env.NODE_ENV = "development";
    delete env.VERCEL;

    const res = await readTestingHealth();
    assert.equal(res.environment, "development");
    assert.equal(res.localArtifactsAvailable, true);
    for (const layer of res.layers) {
      assert.equal(layer.last.verdict, "unknown");
    }
  });
});
