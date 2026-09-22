import { execFile, execFileSync } from "node:child_process";
import path from "node:path";
import { after, NextResponse } from "next/server";
import { requireSuperadmin } from "@/lib/auth";
import { realtimeBus } from "@/lib/realtime-events";

const ACTIONS = ["add", "take", "queue", "archive", "freeze", "priority", "epic"] as const;
const PRIORITIES = ["P1", "P2", "P3", "P4"] as const;
type Action = (typeof ACTIONS)[number];
type Priority = (typeof PRIORITIES)[number];

function scriptPath() {
  return path.join(process.cwd(), "scripts", "backlog.js");
}

function run(args: string[]) {
  return execFileSync(process.execPath, [scriptPath(), ...args], { cwd: process.cwd(), encoding: "utf8" }).trim();
}

function board() {
  return JSON.parse(run(["list", "--json"]));
}

/* Publishing the board is a network fetch + push (and the push runs the project's
 * pre-push gates), which used to block every write for ~12s. The mutation is now
 * applied and committed locally (`--defer`) so the request returns immediately,
 * and the fetch/push runs after the response. Bursts coalesce: while a sync is
 * running, further writes only mark it dirty and it loops once more. */
let syncPending = false;
let syncRunning: Promise<void> | null = null;

function runSync(): Promise<void> {
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      [scriptPath(), "sync"],
      { cwd: process.cwd(), encoding: "utf8" },
      (error, _stdout, stderr) => {
        if (error) console.error(`backlog: background sync failed: ${String(stderr || error.message).trim()}`);
        resolve();
      }
    );
  });
}

function scheduleSync(): Promise<void> {
  syncPending = true;
  if (!syncRunning) {
    syncRunning = (async () => {
      while (syncPending) {
        syncPending = false;
        await runSync();
      }
      syncRunning = null;
    })();
  }
  return syncRunning;
}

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
    return NextResponse.json(board());
  } catch (error) {
    return NextResponse.json({ error: scriptError(error) }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const auth = await requireSuperadmin(request);
  if (auth instanceof NextResponse) return auth;

  try {
    const body = await request.json() as Record<string, unknown>;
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

    let args: string[];
    if (action === "add") args = ["add", task!, ...(priority ? ["--p", priority] : []), ...(evidence ? ["--evidence", evidence] : []), ...(epic ? ["--epic", epic] : [])];
    else if (action === "take") args = ["take", id!, ...(handoff ? ["--handoff", handoff] : [])];
    else if (action === "queue") args = ["queue", id!];
    else if (action === "archive") args = ["archive", id!, ...(closed ? ["--closed", closed] : [])];
    else if (action === "freeze") args = ["freeze", id!, "--why", why!, "--reopen", reopen!];
    else if (action === "priority") args = ["priority", id!, "--p", priority!];
    else args = ["epic", id!, "--to", to!];

    const result = run([...args, "--defer"]);
    realtimeBus.dispatchGlobal({ type: "backlog_changed", data: { action, result } });
    const snapshot = board();
    after(() => scheduleSync());
    return NextResponse.json({ ok: true, result, board: snapshot });
  } catch (error) {
    return NextResponse.json({ error: scriptError(error) }, { status: 400 });
  }
}
