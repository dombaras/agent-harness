// test-wiring-waived: executed by services/board package.json "test" (tsx --test src/lib/*.test.ts)
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  DEFAULT_RUNNER_LOG_LINES,
  MAX_RUNNER_LOG_BYTES,
  MAX_RUNNER_LOG_LINES,
  RUNNER_LOG_REL_PATH,
  clampRunnerLogLines,
  readRunnerLogTail,
} from "./agent-loop-log";
import {
  HEAL_SOURCES,
  buildFactoryView,
  buildHealView,
  readAgentLoop,
  readHealScorecard,
  readHealSourcesFreshness,
} from "./agent-loop";
import { GET as getRunnerLog } from "@/app/api/console/agent-loop/runner-log/route";

const env = process.env as Record<string, string | undefined>;

function writeFiles(base: string, files: Record<string, string | Record<string, unknown>>): void {
  for (const [rel, value] of Object.entries(files)) {
    const full = path.join(base, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, typeof value === "string" ? value : JSON.stringify(value));
  }
}

async function withTempRoot(
  files: Record<string, string | Record<string, unknown>>,
  run: (dir: string) => Promise<void> | void,
): Promise<void> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "f173-log-"));
  fs.mkdirSync(path.join(dir, ".agents"), { recursive: true });
  fs.mkdirSync(path.join(dir, ".serve"), { recursive: true });
  writeFiles(dir, files);
  try {
    await run(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test("F-173 runner-log: clamps lines, reads missing/empty/bounded tails, truncates >128KB, rejects symlinks", async () => {
  assert.equal(clampRunnerLogLines(undefined), DEFAULT_RUNNER_LOG_LINES);
  assert.equal(clampRunnerLogLines("not-a-number"), DEFAULT_RUNNER_LOG_LINES);
  assert.equal(clampRunnerLogLines(0), 1);
  assert.equal(clampRunnerLogLines("-12"), 1);
  assert.equal(clampRunnerLogLines(9999), MAX_RUNNER_LOG_LINES);
  assert.equal(clampRunnerLogLines("42.9"), 42);

  await withTempRoot({}, (dir) => {
    const missing = readRunnerLogTail(dir, 50);
    assert.equal(missing.available, false);
    assert.equal(missing.path, RUNNER_LOG_REL_PATH);
    assert.deepEqual(missing.lines, []);
    assert.equal(missing.totalLines, 0);
    assert.equal(missing.sizeBytes, 0);
    assert.equal(missing.updatedAt, null);
  });

  await withTempRoot({ ".serve/orchestrator/runner.log": "" }, (dir) => {
    const empty = readRunnerLogTail(dir, 50);
    assert.equal(empty.available, true);
    assert.deepEqual(empty.lines, []);
    assert.equal(empty.truncated, false);
    assert.ok(empty.updatedAt);
  });

  const thirtyLines = Array.from({ length: 30 }, (_, i) => `line-${i + 1}`).join("\n") + "\n";
  await withTempRoot({ ".serve/orchestrator/runner.log": thirtyLines }, (dir) => {
    const tail10 = readRunnerLogTail(dir, 10);
    assert.equal(tail10.available, true);
    assert.equal(tail10.lines.length, 10);
    assert.equal(tail10.lines[0], "line-21");
    assert.equal(tail10.lines[9], "line-30");
    assert.equal(tail10.totalLines, 30);
    assert.equal(tail10.truncated, true);

    const all = readRunnerLogTail(dir, 200);
    assert.equal(all.lines.length, 30);
    assert.equal(all.truncated, false);
  });

  // >128KB log: reads only trailing 128KB, drops partial first line, preserves tail.
  const bigLine = "x".repeat(120);
  const bigLinesCount = Math.ceil((MAX_RUNNER_LOG_BYTES + 30_000) / (bigLine.length + 12));
  const bigLog = Array.from({ length: bigLinesCount }, (_, i) => `entry-${String(i).padStart(5, "0")}-${bigLine}`).join("\n") + "\n";
  await withTempRoot({ ".serve/orchestrator/runner.log": bigLog }, (dir) => {
    const res = readRunnerLogTail(dir, 500);
    assert.equal(res.available, true);
    assert.equal(res.truncated, true);
    assert.equal(res.sizeBytes, Buffer.byteLength(bigLog, "utf8"));
    assert.ok(res.lines.length > 0 && res.lines.length <= 500);
    assert.equal(res.lines[res.lines.length - 1], `entry-${String(bigLinesCount - 1).padStart(5, "0")}-${bigLine}`);
    assert.ok(res.lines[0].startsWith("entry-"));
  });

  // Symlink escape must be rejected.
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), "f173-log-out-"));
  try {
    const secretFile = path.join(outside, "secret.log");
    fs.writeFileSync(secretFile, "SECRET-LOG-LINE\n");
    await withTempRoot({}, (dir) => {
      fs.mkdirSync(path.join(dir, ".serve", "orchestrator"), { recursive: true });
      fs.symlinkSync(secretFile, path.join(dir, ".serve", "orchestrator", "runner.log"));
      const escaped = readRunnerLogTail(dir, 50);
      assert.equal(escaped.available, false);
      assert.deepEqual(escaped.lines, []);
    });
  } finally {
    fs.rmSync(outside, { recursive: true, force: true });
  }
});

test("F-173 runner-log route: enforces auth and returns clamped log tail", async () => {
  const sample = Array.from({ length: 12 }, (_, i) => `tick-${i + 1}`).join("\n") + "\n";
  await withTempRoot({ ".serve/orchestrator/runner.log": sample }, async (dir) => {
    const prevTokens = env.BOARD_TOKENS;
    const prevRoots = env.BOARD_PROJECT_ROOTS;
    const prevVercel = env.VERCEL;
    env.BOARD_TOKENS = "tok-log:LogProj";
    env.BOARD_PROJECT_ROOTS = `LogProj:${dir}`;
    delete env.VERCEL;
    try {
      const unauth = await getRunnerLog(new Request("http://127.0.0.1:3021/api/console/agent-loop/runner-log"));
      assert.equal(unauth.status, 401);

      const forbidden = await getRunnerLog(
        new Request("http://127.0.0.1:3021/api/console/agent-loop/runner-log", {
          headers: { cookie: "board_token=bad" },
        }),
      );
      assert.equal(forbidden.status, 403);

      const ok = await getRunnerLog(
        new Request("http://127.0.0.1:3021/api/console/agent-loop/runner-log?lines=4", {
          headers: { cookie: "board_token=tok-log" },
        }),
      );
      assert.equal(ok.status, 200);
      const body = (await ok.json()) as { available: boolean; lines: string[]; totalLines: number; truncated: boolean };
      assert.equal(body.available, true);
      assert.deepEqual(body.lines, ["tick-9", "tick-10", "tick-11", "tick-12"]);
      assert.equal(body.totalLines, 12);
      assert.equal(body.truncated, true);
    } finally {
      if (prevTokens === undefined) delete env.BOARD_TOKENS; else env.BOARD_TOKENS = prevTokens;
      if (prevRoots === undefined) delete env.BOARD_PROJECT_ROOTS; else env.BOARD_PROJECT_ROOTS = prevRoots;
      if (prevVercel === undefined) delete env.VERCEL; else env.VERCEL = prevVercel;
    }
  });
});

test("F-173 operations: exposes live/stale landLock, live serves, AIMD window, and runnerLog preview", async () => {
  const now = Date.now();
  await withTempRoot(
    {
      ".serve/orchestrator/state.json": {
        aimd: {
          limit: 2,
          action: "increase",
          healthyTicks: 1,
          cooldownUntil: now + 60_000,
          reasons: [{ code: "healthy", detail: "2 healthy ticks" }],
        },
        jobs: {},
      },
      ".serve/orchestrator/land.lock/holder.json": {
        holder: "lander-1",
        feature: "F-173",
        pid: process.pid,
        startedAt: now - 30_000,
        heartbeatAt: now - 1_000,
        ttlMs: 900_000,
      },
      ".serve/web.pid": { pid: process.pid, name: "web", group: "dev", cmd: "next dev", heavy: false, port: 3021, startedAt: new Date(now - 5_000).toISOString() },
      ".serve/dead.pid": { pid: 2 ** 30, name: "dead-proc", cmd: "gone" },
      ".serve/orchestrator/runner.log": "runner started\nstep 1 ok\n",
    },
    async (dir) => {
      const prevNodeEnv = env.NODE_ENV;
      const prevVercel = env.VERCEL;
      env.NODE_ENV = "development";
      delete env.VERCEL;
      try {
        const res = await readAgentLoop(dir);
        assert.equal(res.operations.landLock.present, true);
        assert.equal(res.operations.landLock.live, true);
        assert.equal(res.operations.landLock.stale, false);
        assert.equal(res.operations.landLock.holder, "lander-1");
        assert.equal(res.operations.landLock.feature, "F-173");
        assert.ok(res.operations.landLock.since);

        assert.equal(res.operations.serves.length, 1);
        assert.equal(res.operations.serves[0]?.name, "web");
        assert.equal(res.operations.serves[0]?.port, 3021);
        assert.equal(res.operations.serves[0]?.group, "dev");

        assert.equal(res.operations.aimd.available, true);
        assert.equal(res.operations.aimd.limit, 2);
        assert.equal(res.operations.aimd.action, "increase");
        assert.equal(res.operations.aimd.healthyTicks, 1);
        assert.equal(res.operations.aimd.reasons[0]?.code, "healthy");

        assert.equal(res.operations.runnerLog.available, true);
        assert.deepEqual(res.operations.runnerLog.lines, ["runner started", "step 1 ok"]);
        assert.ok(res.operations.runnerLog.sizeBytes > 0);
      } finally {
        if (prevNodeEnv === undefined) delete env.NODE_ENV; else env.NODE_ENV = prevNodeEnv;
        if (prevVercel === undefined) delete env.VERCEL; else env.VERCEL = prevVercel;
      }
    },
  );
});

test("F-173 heal: evaluates 6 source freshness statuses, scorecard + traversal guard, devStatus, and handoffQueue", async () => {
  const now = Date.parse("2026-12-12T12:00:00.000Z");
  await withTempRoot(
    {
      ".agents/heal.json": {
        mode: "assist",
        sources: ["nightly", "gate", "doctor", "drift", "ci"],
        source_freshness_sec: { nightly: 3600, gate: 3600, doctor: 3600, drift: 3600, ci: 3600 },
        kill_switch: false,
      },
      ".agents/qa-runs/nightly/latest.json": { verdict: "pass", finishedAt: "2026-12-12T11:30:00.000Z" },
      ".agents/qa-runs/gates/ledger.jsonl": `${JSON.stringify({ phase: "quick", result: "pass", at: "2026-12-12T09:00:00.000Z" })}\n`,
      ".agents/qa-runs/doctor/latest.json": { at: "2026-12-12T11:50:00.000Z", ok: true, drift: 0 },
      ".agents/qa-runs/ci/latest.json": { at: "2026-12-12T11:55:00.000Z" }, // missing runs array -> invalid
      ".agents/qa-runs/heal/latest.json": {
        generated_at: "2026-12-12T11:45:00.000Z",
        hhi: 84.2,
        report: "reports/r1/report.json",
      },
      ".agents/qa-runs/heal/reports/r1/report.json": {
        generated_at: "2026-12-12T11:45:00.000Z",
        window_days: 14,
        sample_count: 120,
        safety_violation: false,
        hhi: 84.2,
        trend: 2.5,
        top_driver: { id: "gate_pass_rate", label: "Gate pass rate", value: 0.9, target: 0.95, burn: 2, infinite: false },
        rows: [
          { id: "gate_pass_rate", label: "Gate pass rate", unit: "ratio", direction: "up", target: 0.95, source: "gate", value: 0.9, baseline: 0.85, delta: 0.05 },
          { id: "mttr_min", label: "MTTR", unit: "minutes", direction: "down", target: 30, source: "heal", value: null, baseline: null, delta: null },
        ],
      },
    },
    (dir) => {
      const healPolicy = JSON.parse(fs.readFileSync(path.join(dir, ".agents/heal.json"), "utf8"));
      const latest = JSON.parse(fs.readFileSync(path.join(dir, ".agents/qa-runs/heal/latest.json"), "utf8"));

      const sources = readHealSourcesFreshness(dir, healPolicy, null, now);
      assert.deepEqual(sources.map((s) => s.source), [...HEAL_SOURCES]);
      const bySrc = Object.fromEntries(sources.map((s) => [s.source, s]));
      assert.equal(bySrc.nightly.status, "fresh");
      assert.equal(bySrc.nightly.ageMs, 30 * 60 * 1000);
      assert.equal(bySrc.gate.status, "stale");
      assert.equal(bySrc.doctor.status, "fresh");
      assert.equal(bySrc.drift.status, "fresh");
      assert.equal(bySrc.ci.status, "invalid");
      assert.match(bySrc.ci.error ?? "", /missing runs/);
      assert.equal(bySrc.uat.status, "unconfigured");

      // Missing artifact when configured -> missing.
      const withUat = readHealSourcesFreshness(dir, { ...healPolicy, sources: [...HEAL_SOURCES] }, null, now);
      assert.equal(withUat.find((s) => s.source === "uat")?.status, "missing");

      const scorecard = readHealScorecard(dir, latest);
      assert.ok(scorecard);
      assert.equal(scorecard.hhi, 84.2);
      assert.equal(scorecard.trend, 2.5);
      assert.equal(scorecard.windowDays, 14);
      assert.equal(scorecard.sampleCount, 120);
      assert.equal(scorecard.safetyViolation, false);
      assert.equal(scorecard.observedCount, 1);
      assert.equal(scorecard.totalCount, 2);
      assert.equal(scorecard.topDriver?.id, "gate_pass_rate");

      // Traversal in latest.report must return null.
      assert.equal(readHealScorecard(dir, { ...latest, report: "../../../../etc/passwd" }), null);

      const factory = buildFactoryView({
        now,
        events: [],
        pause: null,
        approvals: {},
        landLock: null,
        jobs: [{ id: "F-190-implement", feature: "F-190", phase: "implement", state: "running", worker: "builder", enqueuedAt: now - 45_000 }],
        rows: [
          { id: "F-190", task: "[heal:gate:1111aaaa] active fix", priority: "P1", kind: "inprogress", epic: "heal" },
          { id: "F-191", task: "[heal:gate:2222bbbb] ready fix", priority: "P2", kind: "open", epic: "heal" },
        ],
      });

      const view = buildHealView({
        now,
        policy: { kill_switch: false },
        healPolicy,
        latest,
        sources,
        scorecard,
        factory,
        rows: [
          { id: "F-190", task: "[heal:gate:1111aaaa] active fix", priority: "P1", kind: "inprogress", epic: "heal" },
          { id: "F-191", task: "[heal:gate:2222bbbb] ready fix", priority: "P2", kind: "open", epic: "heal" },
        ],
        state: {
          red_main: false,
          error_budget_frozen: true,
          consecutive_failures: 1,
          items: [
            {
              id: "heal-gate-1111aaaa",
              signature: "1111aaaa99990000",
              sig8: "1111aaaa",
              source: "gate",
              title: "active fix",
              state: "classified",
              class: "product",
              severity: "P1",
              risk: "low",
              risk_reason: "scoped file",
              tier: "T1",
              repro: "re-run gate:quick",
              error_line: "test failed on line 12",
              evidence: [{ kind: "log", pointer: ".agents/qa-runs/gates/1.log", text: "test failed on line 12" }],
              last_seen: "2026-12-12T11:50:00.000Z",
              attempts: [{ id: "att-1", action: "patch", playbook: "patch", ok: false, reason: "lint fail", finished_at: "2026-12-12T11:40:00.000Z", duration_ms: 1200 }],
            },
            {
              id: "heal-gate-2222bbbb",
              sig8: "2222bbbb",
              source: "gate",
              title: "ready fix",
              state: "classified",
              class: "product",
              last_seen: "2026-12-12T11:00:00.000Z",
            },
            {
              id: "heal-gate-3333cccc",
              sig8: "3333cccc",
              source: "gate",
              title: "awaiting board row",
              state: "classified",
              class: "product",
              last_seen: "2026-12-12T10:00:00.000Z",
            },
            {
              id: "heal-gate-4444dddd",
              sig8: "4444dddd",
              source: "gate",
              title: "closed fix",
              state: "closed",
              class: "product",
              last_seen: "2026-12-12T09:00:00.000Z",
            },
          ],
        },
      });

      assert.equal(view.mode, "assist");
      assert.equal(view.guards?.errorBudgetFrozen, true);
      assert.equal(view.guards?.consecutiveFailures, 1);
      assert.equal(view.sources?.length, 6);
      assert.equal(view.scorecard?.hhi, 84.2);

      const inDev = view.items.find((i) => i.id === "heal-gate-1111aaaa");
      assert.equal(inDev?.signature, "1111aaaa99990000");
      assert.equal(inDev?.repro, "re-run gate:quick");
      assert.equal(inDev?.errorSnippet, "test failed on line 12");
      assert.equal(inDev?.evidencePointer, ".agents/qa-runs/gates/1.log");
      assert.equal(inDev?.tier, "T1");
      assert.equal(inDev?.riskReason, "scoped file");
      assert.equal(inDev?.boardRow, "F-190");
      assert.equal(inDev?.readyForDev, false);
      assert.equal(inDev?.devStatus?.station, "implement");
      assert.equal(inDev?.devStatus?.state, "running");
      assert.equal(inDev?.devStatus?.feature, "F-190");
      assert.equal(inDev?.attemptHistory.length, 1);
      assert.equal(inDev?.attemptHistory[0]?.summary, "lint fail");
      assert.equal(inDev?.attemptHistory[0]?.durationMs, 1200);

      // handoffQueue order: readyForDev -> active in Dev -> awaitingBoardRow (closed excluded).
      assert.deepEqual(
        view.handoffQueue?.map((i) => i.id),
        ["heal-gate-2222bbbb", "heal-gate-1111aaaa", "heal-gate-3333cccc"],
      );
    },
  );
});
