// test-wiring-waived: executed by services/board package.json "test" (tsx --test src/lib/*.test.ts)
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  ARTIFACT_KEYS,
  MAX_ARTIFACT_BYTES,
  readFeatureArtifactChecklist,
  readFeatureArtifactChecklists,
  readFeatureArtifacts,
} from "./agent-loop-artifacts";
import { buildFactoryView } from "./agent-loop-factory";
import { GET as getArtifacts } from "@/app/api/console/agent-loop/artifacts/route";

const env = process.env as Record<string, string | undefined>;

function writeFiles(base: string, files: Record<string, string | Record<string, unknown>>): void {
  for (const [rel, value] of Object.entries(files)) {
    const full = path.join(base, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, typeof value === "string" ? value : JSON.stringify(value));
  }
}

function withTempWorkspace(run: (ctx: { sandbox: string; repoRoot: string; worktreesRoot: string }) => Promise<void> | void): Promise<void> {
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), "f173-artifacts-"));
  const repoRoot = path.join(sandbox, "demo-repo");
  const worktreesRoot = path.join(sandbox, ".worktrees", "demo-repo");
  fs.mkdirSync(path.join(repoRoot, ".agents"), { recursive: true });
  return Promise.resolve()
    .then(() => run({ sandbox, repoRoot, worktreesRoot }))
    .finally(() => {
      fs.rmSync(sandbox, { recursive: true, force: true });
    });
}

test("F-173 artifacts: reads meta.json slug, prefix fallback, qaPlan, handoff, and checklist", async () => {
  await withTempWorkspace(({ repoRoot }) => {
    writeFiles(repoRoot, {
      ".agents/features/custom-slug/meta.json": { id: "F-173", kind: "feature" },
      ".agents/features/custom-slug/intent.md": "# Intent\nUser value",
      ".agents/features/custom-slug/plan.md": "# Plan\nSlices",
      ".agents/qa-plans/F-173.md": "# QA Plan\nCoverage",
      ".agents/handoffs/F-173.md": "# Handoff\nDone",
      ".agents/features/f-174-prefix-only/scope.md": "# Scope\nBoundaries",
    });

    const res = readFeatureArtifacts(repoRoot, "f-173");
    assert.ok(res);
    assert.equal(res.feature, "F-173");
    assert.equal(res.slug, "custom-slug");
    assert.equal(res.source, "root");
    assert.deepEqual(res.artifacts.map((a) => a.key), [...ARTIFACT_KEYS]);

    const byKey = Object.fromEntries(res.artifacts.map((a) => [a.key, a]));
    assert.equal(byKey.intent.exists, true);
    assert.equal(byKey.intent.content, "# Intent\nUser value");
    assert.equal(byKey.intent.path, ".agents/features/custom-slug/intent.md");
    assert.equal(byKey.plan.exists, true);
    assert.equal(byKey.scope.exists, false);
    assert.equal(byKey.scope.content, null);
    assert.equal(byKey.diagnosis.exists, false);
    assert.equal(byKey.tests.exists, false);
    assert.equal(byKey.qaPlan.exists, true);
    assert.equal(byKey.qaPlan.content, "# QA Plan\nCoverage");
    assert.equal(byKey.handoff.exists, true);

    const prefixRes = readFeatureArtifacts(repoRoot, "F-174");
    assert.equal(prefixRes?.slug, "f-174-prefix-only");
    assert.equal(prefixRes?.artifacts.find((a) => a.key === "scope")?.exists, true);

    const missingRes = readFeatureArtifacts(repoRoot, "F-999");
    assert.equal(missingRes?.source, "none");
    assert.equal(missingRes?.slug, null);
    assert.ok(missingRes?.artifacts.every((a) => !a.exists && a.content === null));

    assert.deepEqual(readFeatureArtifactChecklist(repoRoot, "F-173"), {
      intent: true,
      scope: false,
      diagnosis: false,
      plan: true,
      tests: false,
      qaPlan: true,
      handoff: true,
    });

    const batch = readFeatureArtifactChecklists(repoRoot, [{ feature: "F-173" }, { feature: "F-174" }]);
    assert.equal(batch["F-173"]?.plan, true);
    assert.equal(batch["F-174"]?.scope, true);
  });
});

test("F-173 artifacts: active sibling worktree takes precedence over root; empty worktree falls back", async () => {
  await withTempWorkspace(({ repoRoot, worktreesRoot }) => {
    writeFiles(repoRoot, {
      ".agents/features/f-173-redesign/plan.md": "root plan",
      ".agents/features/f-175-fallback/intent.md": "root intent",
    });
    const wt173 = path.join(worktreesRoot, "f-173");
    writeFiles(wt173, {
      ".agents/features/f-173-redesign/plan.md": "worktree plan (newer)",
      ".agents/qa-plans/F-173.md": "worktree qa plan",
    });
    const wt175 = path.join(worktreesRoot, "f-175");
    fs.mkdirSync(path.join(wt175, ".agents"), { recursive: true });

    const fromWt = readFeatureArtifacts(repoRoot, "F-173");
    assert.equal(fromWt?.source, "worktree");
    assert.equal(fromWt?.artifacts.find((a) => a.key === "plan")?.content, "worktree plan (newer)");
    assert.equal(fromWt?.artifacts.find((a) => a.key === "qaPlan")?.exists, true);

    // Worktree exists but has no F-175 docs yet -> gracefully falls back to root.
    const fallback = readFeatureArtifacts(repoRoot, "F-175");
    assert.equal(fallback?.source, "root");
    assert.equal(fallback?.artifacts.find((a) => a.key === "intent")?.content, "root intent");
  });
});

test("F-173 artifacts: invalid feature ids, outside worktree hints, and symlink escapes are rejected", async () => {
  await withTempWorkspace(({ sandbox, repoRoot }) => {
    const outsideDir = path.join(sandbox, "outside-secret");
    writeFiles(outsideDir, {
      "secret.txt": "TOP-SECRET-DATA",
      "plan.md": "ESCAPED-DIR-SECRET",
      ".agents/features/f-501-evil/plan.md": "ESCAPED-WORKTREE-SECRET",
    });

    writeFiles(repoRoot, {
      ".agents/features/f-501-real/intent.md": "safe intent",
      ".agents/qa-plans/.keep": "",
    });
    fs.symlinkSync(path.join(outsideDir, "secret.txt"), path.join(repoRoot, ".agents/features/f-501-real/plan.md"));
    fs.symlinkSync(path.join(outsideDir, "secret.txt"), path.join(repoRoot, ".agents/qa-plans/F-501.md"));
    fs.symlinkSync(outsideDir, path.join(repoRoot, ".agents/features/f-502-symlink-dir"));

    for (const bad of ["", "../etc/passwd", "F-", "F-12/plan", "F-12..34", "feature-1"]) {
      assert.equal(readFeatureArtifacts(repoRoot, bad), null, `expected null for ${bad}`);
    }

    // Outside worktreeHint must be ignored and never read.
    const res = readFeatureArtifacts(repoRoot, "F-501", { worktreeHint: outsideDir });
    assert.equal(res?.source, "root");
    assert.equal(res?.artifacts.find((a) => a.key === "intent")?.content, "safe intent");
    // Symlinked plan.md & qa-plans/F-501.md pointing outside .agents must be rejected.
    const escapedPlan = res?.artifacts.find((a) => a.key === "plan");
    assert.equal(escapedPlan?.exists, false);
    assert.equal(escapedPlan?.content, null);
    const escapedQa = res?.artifacts.find((a) => a.key === "qaPlan");
    assert.equal(escapedQa?.exists, false);
    assert.equal(escapedQa?.content, null);

    // Symlinked feature directory escaping .agents/features must be ignored.
    const symDirRes = readFeatureArtifacts(repoRoot, "F-502");
    assert.equal(symDirRes?.source, "none");
    assert.equal(symDirRes?.slug, null);
    assert.ok(symDirRes?.artifacts.every((a) => !a.exists));
  });
});

test("F-173 artifacts: files larger than 24KB are truncated safely without UTF-8 corruption", async () => {
  await withTempWorkspace(({ repoRoot }) => {
    // Place a 3-byte UTF-8 arrow right across the 24,576-byte boundary.
    const prefix = "a".repeat(MAX_ARTIFACT_BYTES - 1);
    const bigContent = `${prefix}→${"b".repeat(4000)}`;
    const expectedBytes = Buffer.byteLength(bigContent, "utf8");
    writeFiles(repoRoot, { ".agents/features/f-600-big/plan.md": bigContent });

    const res = readFeatureArtifacts(repoRoot, "F-600");
    const plan = res?.artifacts.find((a) => a.key === "plan");
    assert.equal(plan?.exists, true);
    assert.equal(plan?.truncated, true);
    assert.equal(plan?.bytes, expectedBytes);
    assert.ok(plan?.content && Buffer.byteLength(plan.content, "utf8") <= MAX_ARTIFACT_BYTES);
    assert.equal(plan?.content?.includes("\uFFFD"), false);
  });
});

test("F-173 artifacts route: enforces cookie/token auth, validates feature id 400, and returns worktree docs", async () => {
  await withTempWorkspace(async ({ repoRoot, worktreesRoot }) => {
    const wt = path.join(worktreesRoot, "f-173");
    writeFiles(wt, { ".agents/features/f-173-ui/plan.md": "# Worktree Plan" });
    writeFiles(repoRoot, {
      ".serve/orchestrator/state.json": {
        jobs: { "F-173-implement": { feature: "F-173", phase: "implement", state: "running", worktree: wt } },
      },
    });

    const prevTokens = env.BOARD_TOKENS;
    const prevRoots = env.BOARD_PROJECT_ROOTS;
    const prevVercel = env.VERCEL;
    env.BOARD_TOKENS = "tok-f173:DemoProj";
    env.BOARD_PROJECT_ROOTS = `DemoProj:${repoRoot}`;
    delete env.VERCEL;
    try {
      const unauth = await getArtifacts(new Request("http://127.0.0.1:3021/api/console/agent-loop/artifacts?feature=F-173"));
      assert.equal(unauth.status, 401);

      const forbidden = await getArtifacts(
        new Request("http://127.0.0.1:3021/api/console/agent-loop/artifacts?feature=F-173", {
          headers: { cookie: "board_token=wrong" },
        }),
      );
      assert.equal(forbidden.status, 403);

      const badFeature = await getArtifacts(
        new Request("http://127.0.0.1:3021/api/console/agent-loop/artifacts?feature=../etc/passwd", {
          headers: { cookie: "board_token=tok-f173" },
        }),
      );
      assert.equal(badFeature.status, 400);

      const ok = await getArtifacts(
        new Request("http://127.0.0.1:3021/api/console/agent-loop/artifacts?feature=F-173", {
          headers: { cookie: "board_token=tok-f173" },
        }),
      );
      assert.equal(ok.status, 200);
      const body = (await ok.json()) as { feature: string; source: string; slug: string; artifacts: Array<{ key: string; content: string | null }> };
      assert.equal(body.feature, "F-173");
      assert.equal(body.source, "worktree");
      assert.equal(body.slug, "f-173-ui");
      assert.equal(body.artifacts.find((a) => a.key === "plan")?.content, "# Worktree Plan");
    } finally {
      if (prevTokens === undefined) delete env.BOARD_TOKENS; else env.BOARD_TOKENS = prevTokens;
      if (prevRoots === undefined) delete env.BOARD_PROJECT_ROOTS; else env.BOARD_PROJECT_ROOTS = prevRoots;
      if (prevVercel === undefined) delete env.VERCEL; else env.VERCEL = prevVercel;
    }
  });
});

test("F-173 factory: surfaces enriched job fields, bounded history, row metadata, and artifact checklists", () => {
  const now = Date.UTC(2026, 11, 12, 12, 0, 0);
  const longHistory = Array.from({ length: 25 }, (_, i) => ({
    from: "queued",
    to: i % 2 === 0 ? "admitted" : "running",
    ts: now - (25 - i) * 1000,
    reason: `step-${i}`,
  }));
  const checklist173 = { intent: true, scope: false, diagnosis: false, plan: true, tests: true, qaPlan: false, handoff: false };
  const checklist174 = { intent: true, scope: false, diagnosis: false, plan: false, tests: false, qaPlan: false, handoff: false };

  const view = buildFactoryView({
    now,
    events: [],
    pause: null,
    approvals: {},
    landLock: null,
    jobs: [
      {
        id: "F-173-design",
        feature: "F-173",
        phase: "design",
        state: "running",
        priority: "P1",
        risk: "medium",
        worker: "design",
        steps: ["intent", "scope", "plan", "qa"],
        step: 2,
        attempts: 1,
        retryBudget: 3,
        branch: "f-173",
        worktree: "../.worktrees/agent-harness/f-173",
        owned: ["services/board/src/lib/**"],
        contracts: ["AgentLoopResponse"],
        dependsOn: ["F-169"],
        gate: "test:quick",
        landedSha: "abc1234",
        deploy: { target: "uat" },
        enqueuedAt: now - 10_000,
        updatedAt: now - 1_000,
        history: longHistory,
      },
    ],
    rows: [
      { id: "F-173", task: "Redesign console UI", priority: "P1", kind: "inprogress", epic: "console-loop" },
      { id: "F-174", task: "Follow-up task", priority: "P2", kind: "open", epic: "console-loop" },
    ],
    artifactsByFeature: { "F-173": checklist173, "F-174": checklist174 },
  });

  const designItem = view.stations.find((s) => s.key === "design")?.items[0];
  assert.ok(designItem);
  assert.equal(designItem.jobId, "F-173-design");
  assert.equal(designItem.priority, "P1");
  assert.equal(designItem.risk, "medium");
  assert.deepEqual(designItem.steps, ["intent", "scope", "plan", "qa"]);
  assert.equal(designItem.step, 2);
  assert.equal(designItem.attempts, 1);
  assert.equal(designItem.retryBudget, 3);
  assert.equal(designItem.branch, "f-173");
  assert.equal(designItem.worktree, "../.worktrees/agent-harness/f-173");
  assert.deepEqual(designItem.owned, ["services/board/src/lib/**"]);
  assert.deepEqual(designItem.contracts, ["AgentLoopResponse"]);
  assert.deepEqual(designItem.dependsOn, ["F-169"]);
  assert.equal(designItem.gate, "test:quick");
  assert.equal(designItem.landedSha, "abc1234");
  assert.equal(designItem.deploy, "uat");
  assert.equal(designItem.enqueuedAt, new Date(now - 10_000).toISOString());
  assert.equal(designItem.updatedAt, new Date(now - 1_000).toISOString());
  assert.equal(designItem.task, "Redesign console UI");
  assert.equal(designItem.boardKind, "inprogress");
  assert.equal(designItem.boardPriority, "P1");
  assert.equal(designItem.history.length, 20);
  assert.equal(designItem.history[0]?.reason, "step-5");
  assert.equal(designItem.history[19]?.reason, "step-24");
  assert.deepEqual(designItem.artifacts, checklist173);

  const intakeItem = view.stations.find((s) => s.key === "intake")?.items[0];
  assert.equal(intakeItem?.feature, "F-174");
  assert.equal(intakeItem?.jobId, null);
  assert.deepEqual(intakeItem?.artifacts, checklist174);
});
