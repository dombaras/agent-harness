import { execFile, execFileSync } from "node:child_process";
import path from "node:path";
import { after } from "next/server";

/*
 * Server-side bridge to the external board service (ADR 0001, Phase 4).
 *
 * When `BACKLOG_API_URL` + `BACKLOG_API_TOKEN` are configured, the superadmin
 * backlog routes read/write the external board service instead of shelling out
 * to `scripts/backlog.js` on the local file. The file backend stays the default
 * (and the fallback) until the project is flipped at cutover.
 */

export type BacklogAction =
  | "add"
  | "take"
  | "queue"
  | "archive"
  | "freeze"
  | "priority"
  | "epic";

export interface BoardActionResult {
  ok?: boolean;
  result?: unknown;
  board?: unknown;
}

export function serviceConfigured(): boolean {
  return Boolean(process.env.BACKLOG_API_URL && process.env.BACKLOG_API_TOKEN);
}

function serviceUrl(): string {
  return (process.env.BACKLOG_API_URL ?? "").replace(/\/+$/, "");
}

function projectKey(): string {
  return process.env.BACKLOG_PROJECT ?? "LibraryOS";
}

async function serviceFetch(endpoint: string, init?: RequestInit): Promise<Response> {
  return fetch(`${serviceUrl()}${endpoint}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${process.env.BACKLOG_API_TOKEN}`,
      "X-Project": projectKey(),
      "Content-Type": "application/json",
      ...(init?.headers ?? {}),
    },
    cache: "no-store",
  });
}

/** The board snapshot (service or legacy file), both as the `BacklogBoard` shape. */
export async function readBoard(): Promise<unknown> {
  if (serviceConfigured()) {
    const res = await serviceFetch("/api/board");
    const data = await res.json();
    if (!res.ok) throw new Error((data as { error?: string }).error || `board service error ${res.status}`);
    return data;
  }
  return boardFromFile();
}

/** Apply a validated action, returning the service result + refreshed board. */
export async function applyAction(action: BacklogAction, payload: Record<string, unknown>): Promise<BoardActionResult> {
  if (serviceConfigured()) {
    return applyActionService(action, payload);
  }
  return applyActionFile(action, payload);
}

// ---------------------------------------------------------------- service

async function applyActionService(action: BacklogAction, payload: Record<string, unknown>): Promise<BoardActionResult> {
  const id = typeof payload.id === "string" ? payload.id : "";
  let endpoint: string;
  let body: Record<string, unknown> = {};

  switch (action) {
    case "add":
      endpoint = "/api/items";
      body = {
        task: payload.task,
        priority: payload.priority,
        evidence: payload.evidence,
        epic: payload.epic,
      };
      break;
    case "take":
      endpoint = `/api/items/${encodeURIComponent(id)}/take`;
      body = { handoff: payload.handoff };
      break;
    case "queue":
      endpoint = `/api/items/${encodeURIComponent(id)}/queue`;
      break;
    case "archive":
      endpoint = `/api/items/${encodeURIComponent(id)}/archive`;
      body = { closed: payload.closed };
      break;
    case "freeze":
      endpoint = `/api/items/${encodeURIComponent(id)}/freeze`;
      body = { why: payload.why, reopen: payload.reopen };
      break;
    case "priority":
      endpoint = `/api/items/${encodeURIComponent(id)}/priority`;
      body = { priority: payload.priority };
      break;
    case "epic":
      endpoint = `/api/items/${encodeURIComponent(id)}/epic`;
      body = { to: payload.to };
      break;
  }

  const res = await serviceFetch(endpoint, { method: "POST", body: JSON.stringify(body) });
  const data = (await res.json()) as BoardActionResult & { error?: string };
  if (!res.ok) throw new Error(data.error || `board service error ${res.status}`);
  return { ok: true, result: data.result, board: data.board };
}

// ---------------------------------------------------------------- file

function scriptPath(): string {
  return path.join(process.cwd(), "scripts", "backlog.js");
}

function run(args: string[]): string {
  return execFileSync(process.execPath, [scriptPath(), ...args], { cwd: process.cwd(), encoding: "utf8" }).trim();
}

function boardFromFile(): unknown {
  return JSON.parse(run(["list", "--json"]));
}

/* Publishing the board is a network fetch + push (and the push runs the
 * pre-push gates). The mutation is applied and committed locally (`--defer`) so
 * the request returns immediately; fetch/push runs after the response. Bursts
 * coalesce while a sync runs. */
let syncPending = false;
let syncRunning: Promise<void> | null = null;

function runSync(): Promise<void> {
  return new Promise((resolve) => {
    execFile(process.execPath, [scriptPath(), "sync"], { cwd: process.cwd(), encoding: "utf8" }, (error, _stdout, stderr) => {
      if (error) console.error(`backlog: background sync failed: ${String(stderr || error.message).trim()}`);
      resolve();
    });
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

function applyActionFile(action: BacklogAction, payload: Record<string, unknown>): BoardActionResult {
  const text = (v: unknown) => (typeof v === "string" ? v : undefined);
  const id = text(payload.id);
  const priority = text(payload.priority)?.toUpperCase();
  const task = text(payload.task);
  const evidence = text(payload.evidence);
  const handoff = text(payload.handoff);
  const why = text(payload.why);
  const reopen = text(payload.reopen);
  const closed = text(payload.closed);
  const epic = text(payload.epic);
  const to = text(payload.to);

  let args: string[];
  if (action === "add") args = ["add", task!, ...(priority ? ["--p", priority] : []), ...(evidence ? ["--evidence", evidence] : []), ...(epic ? ["--epic", epic] : [])];
  else if (action === "take") args = ["take", id!, ...(handoff ? ["--handoff", handoff] : [])];
  else if (action === "queue") args = ["queue", id!];
  else if (action === "archive") args = ["archive", id!, ...(closed ? ["--closed", closed] : [])];
  else if (action === "freeze") args = ["freeze", id!, "--why", why!, "--reopen", reopen!];
  else if (action === "priority") args = ["priority", id!, "--p", priority!];
  else args = ["epic", id!, "--to", to!];

  const result = run([...args, "--defer"]);
  const snapshot = boardFromFile();
  // `after()` is only valid inside a request scope (the route); guard so the
  // module is usable from a script/test without throwing.
  try {
    after(() => scheduleSync());
  } catch {
    void scheduleSync();
  }
  return { ok: true, result, board: snapshot };
}
