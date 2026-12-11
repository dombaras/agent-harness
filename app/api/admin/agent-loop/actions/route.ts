import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { NextResponse } from "next/server";
import { requireSuperadmin } from "@/lib/auth";
import { logServerError } from "@/lib/error-log";

/**
 * Allowlisted, structured agent-loop interventions.
 *
 * The tab never spawns a process or accepts free text: each action maps to one
 * fixed write on an existing harness artifact (the same state the CLI owns).
 * Actions require a superadmin session and are only available on a local
 * development checkout — a deployed instance returns 403 and offers no control.
 */

const ACTIONS = [
  "orchestrator-pause",
  "orchestrator-resume",
  "feedback-kill",
  "feedback-unkill",
] as const;

type AgentLoopAction = (typeof ACTIONS)[number];

/* The canonical reason the orchestrator's admission understands as a full stop.
 * `detail` carries the human-readable provenance shown in the tab. */
const PAUSE_REASON = "operator";
const PAUSE_DETAIL = "Paused from the superadmin Agent loop tab";

function isAllowedAction(value: unknown): value is AgentLoopAction {
  return typeof value === "string" && (ACTIONS as readonly string[]).includes(value);
}

function devRoot(...segments: string[]): string {
  return path.join(process.cwd(), ...segments);
}

function localControlsAvailable(): boolean {
  if (process.env.NODE_ENV !== "development" || process.env.VERCEL) return false;
  try {
    return fs.existsSync(devRoot(".agents"));
  } catch {
    return false;
  }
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
 * event as the CLI. Loaded lazily from the checkout; the deployed route never
 * reaches this path (it is 403 before an action is applied). */
function orchestratorStore(): { setPause: (root: string, reason: string | null, detail: string | null) => unknown } | null {
  try {
    const load = createRequire(import.meta.url);
    const mod = load(path.join(process.cwd(), "scripts", "qa", "orchestrator-store.js"));
    return typeof mod?.setPause === "function" ? mod : null;
  } catch {
    return null;
  }
}

function applyFeedback(policy: Record<string, unknown> | null, kill: boolean): Record<string, unknown> {
  const base = policy ?? { schema: "feedback-policy/1" };
  return { ...base, kill_switch: kill };
}

export async function POST(request: Request) {
  const auth = await requireSuperadmin(request);
  if (auth instanceof NextResponse) return auth;

  if (!localControlsAvailable()) {
    return NextResponse.json(
      { error: "Local controls are unavailable in this environment." },
      { status: 403 },
    );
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

  try {
    if (action === "orchestrator-pause" || action === "orchestrator-resume") {
      const pause = action === "orchestrator-pause";
      const store = orchestratorStore();
      if (store) {
        const paused = store.setPause(process.cwd(), pause ? PAUSE_REASON : null, pause ? PAUSE_DETAIL : null);
        return NextResponse.json({ ok: true, action, paused: Boolean(paused) });
      }
      const filePath = devRoot(".serve", "orchestrator", "state.json");
      const next = applyOrchestrator(readJson(filePath), pause);
      writeJsonAtomic(filePath, next);
      return NextResponse.json({ ok: true, action, paused: Boolean(next.paused) });
    }

    const filePath = devRoot(".agents", "feedback.json");
    const next = applyFeedback(readJson(filePath), action === "feedback-kill");
    writeJsonAtomic(filePath, next);
    return NextResponse.json({ ok: true, action, killSwitch: next.kill_switch === true });
  } catch (error) {
    console.error("Agent loop action error:", error);
    void logServerError({
      request,
      error,
      route: "/api/admin/agent-loop/actions",
      status: 500,
      userId: auth.userId,
    });
    return NextResponse.json({ error: "Action failed." }, { status: 500 });
  }
}
