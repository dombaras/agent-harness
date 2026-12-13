import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { NextResponse } from "next/server";
import { requireConsoleProject } from "@/lib/console-auth";
import { projectRoot } from "@/lib/projects";
import {
  ORCHESTRATOR_TIMEOUT_MS,
  buildOrchestratorArgv,
  isOrchestratorAction,
  normalizeFeatureId,
  parseOrchestratorOutput,
} from "@/lib/console-orchestrator";
import { startRunner } from "@/lib/console-runner";
import { retryFailedJob, type RetryStore } from "@/lib/console-retry";
import { restartBoardService } from "@/lib/console-service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * Allowlisted agent-loop interventions (ADR 0002 §2). Each action maps to one
 * fixed write on an existing harness artifact owned by the CLI. The two
 * allocation actions are a deliberate, scoped exception: they delegate to
 * `scripts/orchestrator.js` with a validated `F-<n>` id and a bounded timeout,
 * never free text and never a shell. The target is always the token's
 * registered project root, and only a checkout that actually has `.agents/` is
 * writable.
 */

const ACTIONS = [
  "orchestrator-pause",
  "orchestrator-resume",
  "orchestrator-take",
  "orchestrator-approve",
  "orchestrator-requeue",
  "orchestrator-preview",
  "orchestrator-run",
  "orchestrator-retry",
  "service-restart",
  "feedback-kill",
  "feedback-unkill",
] as const;
type AgentLoopAction = (typeof ACTIONS)[number];

const PAUSE_REASON = "operator";
const PAUSE_DETAIL = "Paused from the harness console";

function isAllowedAction(value: unknown): value is AgentLoopAction {
  return typeof value === "string" && (ACTIONS as readonly string[]).includes(value);
}

function readJson(filePath: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function writeJsonAtomic(filePath: string, value: Record<string, unknown>): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, `.${path.basename(filePath)}.${process.pid}.tmp`);
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + "\n", "utf8");
  fs.renameSync(tmp, filePath);
}

function applyOrchestrator(state: Record<string, unknown> | null, pause: boolean): Record<string, unknown> {
  const base = state ?? { version: 1, seq: 0, updatedAt: 0, jobs: {} };
  const jobs = base.jobs && typeof base.jobs === "object" ? base.jobs : {};
  return {
    ...base,
    version: Number(base.version) || 1,
    seq: (Number(base.seq) || 0) + 1,
    updatedAt: Date.now(),
    paused: pause ? { reason: PAUSE_REASON, detail: PAUSE_DETAIL, at: Date.now() } : null,
    jobs,
  };
}

/* Prefer the harness store so the UI writes the same atomic state + journal
 * event as the CLI. Loaded lazily from the registered checkout. Keep the type
 * broad enough for the retry path, which reads and transitions a failed job. */
interface ConsoleOrchestratorStore extends RetryStore {
  setPause: (root: string, reason: string | null, detail: string | null) => unknown;
}

function orchestratorStore(root: string): ConsoleOrchestratorStore | null {
  try {
    const load = createRequire(import.meta.url);
    const mod = load(path.join(root, "scripts", "qa", "orchestrator-store.js"));
    return typeof mod?.setPause === "function" && typeof mod?.readState === "function" && typeof mod?.transitionJob === "function"
      ? (mod as ConsoleOrchestratorStore)
      : null;
  } catch {
    return null;
  }
}

function applyFeedback(policy: Record<string, unknown> | null, kill: boolean): Record<string, unknown> {
  const base = policy ?? { schema: "feedback-policy/1" };
  return { ...base, kill_switch: kill };
}

/* Phase of the failed job for `feature`, or null when no failed job exists.
 * Retry reuses `take`, whose `createJob` replaces a failed job, so the route
 * confirms the failure is a design job before restarting it (F-178). */
function failedJobPhase(root: string, feature: string): string | null {
  const state = readJson(path.join(root, ".serve", "orchestrator", "state.json"));
  const jobs =
    state && typeof state.jobs === "object" && state.jobs ? (state.jobs as Record<string, unknown>) : {};
  for (const job of Object.values(jobs)) {
    if (!job || typeof job !== "object") continue;
    const record = job as Record<string, unknown>;
    if (String(record.feature ?? "").toUpperCase() === feature && record.state === "failed") {
      return typeof record.phase === "string" ? record.phase : null;
    }
  }
  return null;
}

export async function POST(request: Request) {
  const auth = requireConsoleProject(request);
  if (auth instanceof NextResponse) return auth;

  const root = projectRoot(auth.project);
  if (!root) {
    return NextResponse.json(
      { error: `No project root configured for ${auth.project}. Set BOARD_PROJECT_ROOTS or ~/.config/agent-harness/projects.json.` },
      { status: 400 }
    );
  }
  if (!fs.existsSync(path.join(root, ".agents"))) {
    return NextResponse.json({ error: "Local controls are unavailable for this project." }, { status: 403 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const action = (body as { action?: unknown } | null)?.action;
  if (!isAllowedAction(action)) {
    return NextResponse.json({ error: "Unknown action." }, { status: 400 });
  }

  /* The console rebuilds and restarts its own production build so updated
   * harness code loads. The response returns before the process is stopped;
   * the detached script appends output to .serve/board-service-restart.log. */
  if (action === "service-restart") {
    if (process.env.VERCEL || process.env.NODE_ENV !== "production") {
      return NextResponse.json(
        { error: "Restart is only available for a local production build of the console.", action },
        { status: 409 }
      );
    }
    const restart = restartBoardService();
    if (!restart.started) {
      return NextResponse.json(
        { error: restart.detail || "Could not restart the board service.", action, restart },
        { status: restart.reason === "not_found" ? 409 : 500 }
      );
    }
    return NextResponse.json({ ok: true, action, feature: null, result: {}, restart });
  }

  if (isOrchestratorAction(action)) {
    /* Starting the loop is detached: the request returns as soon as the child
     * is spawned, never after the design authors finish (F-157). */
    if (action === "orchestrator-run") {
      const runner = startRunner(root);
      if (runner.reason === "spawn_failed") {
        return NextResponse.json({ error: runner.detail || "Could not start the runner.", action, runner }, { status: 500 });
      }
      if (runner.reason === "disabled" || runner.reason === "paused") {
        return NextResponse.json(
          { error: runner.reason === "paused" ? "The orchestrator is paused." : "Autonomy is off.", action, runner },
          { status: 409 }
        );
      }
      return NextResponse.json({ ok: true, action, feature: null, runner, result: {} });
    }

    const feature =
      action === "orchestrator-preview"
        ? null
        : normalizeFeatureId((body as { feature?: unknown } | null)?.feature);
    if (action !== "orchestrator-preview" && !feature) {
      return NextResponse.json({ error: "A valid feature id (F-<number>) is required." }, { status: 400 });
    }
    /* Retry re-creates a design job via `take`; a failed implement job needs an
     * operator decision, so refuse rather than silently restarting design (F-178). */
    if (action === "orchestrator-retry" && failedJobPhase(root, feature ?? "") !== "design") {
      return NextResponse.json(
        {
          error:
            "Retry is only available for a failed design job. Open the run and requeue it explicitly.",
        },
        { status: 422 }
      );
    }

    /* Retry is a journal write, not a legacy migration: move the feature's
     * failed job back into the queue through the store so the console reports a
     * plain refusal instead of the CLI's "not a legacy ready-enqueue job". The
     * CLI below stays as a fallback for checkouts without the store. */
    if (action === "orchestrator-requeue" && feature) {
      const store = orchestratorStore(root);
      if (store) {
        const retry = retryFailedJob(store, root, feature);
        if (!retry.ok) {
          return NextResponse.json({ error: retry.error, action, feature }, { status: retry.status });
        }
        /* The job is queued; start the detached loop so it is actually admitted
         * and retried rather than waiting for another terminal command. */
        const runner = startRunner(root);
        return NextResponse.json({ ok: true, action, feature, result: { job: retry.job }, runner });
      }
    }
    const cli = path.join(root, "scripts", "orchestrator.js");
    if (!fs.existsSync(cli)) {
      return NextResponse.json({ error: "The orchestrator CLI is unavailable for this project." }, { status: 409 });
    }
    const result = spawnSync(process.execPath, [cli, ...buildOrchestratorArgv(action, feature)], {
      cwd: root,
      encoding: "utf8",
      timeout: ORCHESTRATOR_TIMEOUT_MS,
      maxBuffer: 1024 * 1024,
    });
    if (result.error) {
      console.error("Agent loop orchestrator spawn error:", result.error);
      return NextResponse.json({ error: "Action failed." }, { status: 500 });
    }
    const parsed = parseOrchestratorOutput(result.stdout ?? "");
    if (result.status !== 0) {
      const detail =
        (result.stderr || "The orchestrator refused the action.").trim().split(/\r?\n/).pop() ||
        "The orchestrator refused the action.";
      return NextResponse.json({ error: detail.slice(0, 500), action, feature, result: parsed }, { status: 422 });
    }
    /* A take or retry only journals/creates a queued job. Start the detached
     * loop so the row actually advances instead of waiting for a terminal
     * command (F-157, F-178). */
    const runner =
      action === "orchestrator-take" || action === "orchestrator-retry" ? startRunner(root) : null;
    return NextResponse.json({ ok: true, action, feature, result: parsed, ...(runner ? { runner } : {}) });
  }

  try {
    if (action === "orchestrator-pause" || action === "orchestrator-resume") {
      const pause = action === "orchestrator-pause";
      const store = orchestratorStore(root);
      if (store) {
        const paused = store.setPause(root, pause ? PAUSE_REASON : null, pause ? PAUSE_DETAIL : null);
        return NextResponse.json({ ok: true, action, paused: Boolean(paused) });
      }
      const filePath = path.join(root, ".serve", "orchestrator", "state.json");
      const next = applyOrchestrator(readJson(filePath), pause);
      writeJsonAtomic(filePath, next);
      return NextResponse.json({ ok: true, action, paused: Boolean(next.paused) });
    }

    const filePath = path.join(root, ".agents", "feedback.json");
    const next = applyFeedback(readJson(filePath), action === "feedback-kill");
    writeJsonAtomic(filePath, next);
    return NextResponse.json({ ok: true, action, killSwitch: next.kill_switch === true });
  } catch (error) {
    console.error("Agent loop action error:", error);
    return NextResponse.json({ error: "Action failed." }, { status: 500 });
  }
}
