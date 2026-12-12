// test-wiring-waived: executed by services/board package.json "test" (tsx --test src/lib/*.test.ts)
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { runnerLockPath, runnerLogPath, shellQuote, startRunner, type RunnerDeps } from "./console-runner";

/** F-157 — the console may start at most one detached bounded runner. */

function withRoot(run: (root: string) => void): void {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "f157-runner-"));
  try {
    fs.mkdirSync(path.join(root, ".agents"), { recursive: true });
    fs.mkdirSync(path.join(root, ".serve", "orchestrator"), { recursive: true });
    fs.writeFileSync(path.join(root, ".agents", "orchestrator.json"), JSON.stringify({ enabled: true }));
    run(root);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

function journal(root: string, jobs: Record<string, unknown>, paused: unknown = null): void {
  fs.writeFileSync(
    path.join(root, ".serve", "orchestrator", "state.json"),
    JSON.stringify({ version: 1, seq: 1, paused, jobs }),
  );
}

const QUEUED = {
  "F-101:design": { id: "F-101:design", feature: "F-101", phase: "design", state: "queued", step: 0 },
};

function fakeDeps(overrides: Partial<RunnerDeps> = {}): { deps: RunnerDeps; calls: string[][] } {
  const calls: string[][] = [];
  return {
    calls,
    deps: {
      spawn: (_file, args) => {
        calls.push(args);
        return { pid: 4242, unref: () => undefined, on: () => undefined };
      },
      isAlive: () => true,
      bootId: () => "boot-1",
      processStart: () => "start-1",
      now: () => 1234,
      ...overrides,
    },
  };
}

test("F-157 runner: a queued journal job starts one detached runner and records its lock", () => {
  withRoot((root) => {
    journal(root, QUEUED);
    const { deps, calls } = fakeDeps();
    const result = startRunner(root, deps);

    assert.equal(result.started, true);
    assert.equal(result.reason, "started");
    assert.equal(result.pid, 4242);
    assert.equal(calls.length, 1);
    assert.ok(calls[0].includes("run"), "the detached child runs the orchestrator run loop");
    assert.ok(calls[0].includes("--max-steps"), "the child is bounded");

    const lock = JSON.parse(fs.readFileSync(runnerLockPath(root), "utf8"));
    assert.equal(lock.pid, 4242);
    assert.equal(lock.bootId, "boot-1");
    assert.equal(lock.start, "start-1");
    assert.ok(fs.existsSync(runnerLogPath(root)), "the runner's output goes to a log file");
  });
});

test("F-157 runner: a live lock means a second click never spawns a duplicate", () => {
  withRoot((root) => {
    journal(root, QUEUED);
    const { deps, calls } = fakeDeps();
    assert.equal(startRunner(root, deps).reason, "started");
    const second = startRunner(root, deps);

    assert.equal(second.started, false);
    assert.equal(second.reason, "already_running");
    assert.equal(calls.length, 1);
  });
});

test("F-157 runner: a stale pid is replaced, not treated as running", () => {
  withRoot((root) => {
    journal(root, QUEUED);
    const first = fakeDeps();
    assert.equal(startRunner(root, first.deps).reason, "started");

    const second = fakeDeps({ isAlive: () => false });
    assert.equal(startRunner(root, second.deps).reason, "started");
    assert.equal(second.calls.length, 1);
  });
});

test("F-157 runner: finished-only journals do nothing", () => {
  withRoot((root) => {
    journal(root, { "F-101:design": { id: "F-101:design", feature: "F-101", state: "done" } });
    const { deps, calls } = fakeDeps();
    const result = startRunner(root, deps);

    assert.equal(result.reason, "no_jobs");
    assert.equal(calls.length, 0);
    assert.equal(fs.existsSync(runnerLockPath(root)), false);
  });
});

test("F-157 runner: autonomy off and a paused scheduler are refused before spawn", () => {
  withRoot((root) => {
    journal(root, QUEUED);
    fs.writeFileSync(path.join(root, ".agents", "orchestrator.json"), JSON.stringify({ enabled: false }));
    assert.equal(startRunner(root, fakeDeps().deps).reason, "disabled");

    fs.writeFileSync(path.join(root, ".agents", "orchestrator.json"), JSON.stringify({ enabled: true }));
    journal(root, QUEUED, { reason: "operator" });
    assert.equal(startRunner(root, fakeDeps().deps).reason, "paused");
  });
});

test("F-157 runner: a spawn failure releases the lock so the next click can retry", () => {
  withRoot((root) => {
    journal(root, QUEUED);
    const { deps } = fakeDeps({
      spawn: () => {
        throw new Error("spawn refused");
      },
    });
    const result = startRunner(root, deps);

    assert.equal(result.reason, "spawn_failed");
    assert.match(String(result.detail), /spawn refused/);
    assert.equal(fs.existsSync(runnerLockPath(root)), false);
  });
});

test("F-157 runner: serve.js --cmd quoting survives spaces and single quotes", () => {
  assert.equal(shellQuote("/a b/c'd"), "'/a b/c'\\''d'");
});
