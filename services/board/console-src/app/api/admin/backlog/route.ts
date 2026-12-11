import { NextResponse } from "next/server";
import { requireSuperadmin } from "@/lib/auth";
import { realtimeBus } from "@/lib/realtime-events";
import { applyAction, readBoard, type BacklogAction } from "@/lib/board-service";
import { logServerError } from "@/lib/error-log";

const ACTIONS = ["add", "take", "queue", "archive", "freeze", "priority", "epic"] as const;
const PRIORITIES = ["P1", "P2", "P3", "P4"] as const;
type Action = (typeof ACTIONS)[number];
type Priority = (typeof PRIORITIES)[number];

function text(value: unknown) {
  return typeof value === "string" ? value.trim() : undefined;
}

function scriptError(error: unknown) {
  if (typeof error === "object" && error !== null && "stderr" in error) {
    const stderr = (error as { stderr?: string | Buffer }).stderr;
    if (stderr) return String(stderr).trim();
  }
  return error instanceof Error ? error.message : "Backlog action failed.";
}

export async function GET(request: Request) {
  const auth = await requireSuperadmin(request);
  if (auth instanceof NextResponse) return auth;
  try {
    return NextResponse.json(await readBoard());
  } catch (error) {
    // F-381: a board-read failure is a server error — log it and keep the client
    // body generic (the POST validation path below legitimately returns 400s).
    void logServerError({ request, error, route: '/api/admin/backlog', status: 500 });
    return NextResponse.json({ error: 'Server error' }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const auth = await requireSuperadmin(request);
  if (auth instanceof NextResponse) return auth;

  try {
    const body = (await request.json()) as Record<string, unknown>;
    const action = text(body.action)?.toLowerCase() as Action | undefined;
    const id = text(body.id);
    const priority = text(body.priority)?.toUpperCase() as Priority | undefined;
    const task = text(body.task);
    const evidence = text(body.evidence);
    const handoff = text(body.handoff);
    const why = text(body.why);
    const reopen = text(body.reopen);
    const closed = text(body.closed);
    const epic = text(body.epic);
    const to = text(body.to);

    if (!action || !ACTIONS.includes(action)) throw new Error("action must be add, take, queue, archive, freeze, priority, or epic");
    if (id && !/^(?:F|T)-\d+$/i.test(id)) throw new Error("id must match F-123 or T-123");
    if (priority && !PRIORITIES.includes(priority)) throw new Error("priority must be P1, P2, P3, or P4");
    if (action === "add" && !task) throw new Error("task is required for add");
    if (action !== "add" && !id) throw new Error("id is required for this action");
    if (action === "priority" && !priority) throw new Error("priority is required for priority action");
    if (action === "freeze" && (!why || !reopen)) throw new Error("why and reopen are required for freeze");
    if (action === "epic" && !to) throw new Error("to (epic key) is required for epic action");

    const out = await applyAction(action as BacklogAction, { id, priority, task, evidence, handoff, why, reopen, closed, epic, to });
    // Local SSE subscribers (the superadmin stream) still get the change; with
    // the service backend the service also broadcasts its own stream.
    realtimeBus.dispatchGlobal({ type: "backlog_changed", data: { action, result: out.result } });
    return NextResponse.json({ ok: true, result: out.result, board: out.board });
  } catch (error) {
    return NextResponse.json({ error: scriptError(error) }, { status: 400 });
  }
}
