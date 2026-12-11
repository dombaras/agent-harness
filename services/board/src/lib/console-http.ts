import { NextResponse } from "next/server";
import { publish } from "@/lib/bus";
import { requireConsoleProject } from "@/lib/console-auth";
import { errorResponse } from "@/lib/errors";
import type { Ctx } from "@/lib/http";

/**
 * Console board writes (F-136). These are deliberately isolated from the board
 * API's bearer contract: the same commands run, but authentication comes from
 * the console token (cookie/bearer/header) and the project is always re-derived
 * from that token. The client never supplies a project, root, or token as
 * authority.
 */

export const CONSOLE_ACTIONS = ["queue", "take", "archive", "freeze", "reopen", "priority", "epic"] as const;
export type ConsoleAction = (typeof CONSOLE_ACTIONS)[number];

export function isConsoleAction(value: string): value is ConsoleAction {
  return (CONSOLE_ACTIONS as readonly string[]).includes(value);
}

export type ParsedConsoleAction = { ok: true; args: unknown[] } | { ok: false; error: string };

function str(body: Record<string, unknown>, key: string): string | undefined {
  const value = body[key];
  return value === undefined || value === null ? undefined : String(value);
}

/**
 * Validate the per-action body and return the ordered command arguments. Pure:
 * no database, no request, so the mapping is directly unit-testable.
 */
export function parseConsoleAction(action: ConsoleAction, body: Record<string, unknown>): ParsedConsoleAction {
  switch (action) {
    case "queue":
      return { ok: true, args: [] };
    case "take":
      return { ok: true, args: [str(body, "handoff")] };
    case "archive":
      return { ok: true, args: [str(body, "closed")] };
    case "freeze": {
      const why = str(body, "why") ?? "";
      const reopen = str(body, "reopen") ?? "";
      if (!why.trim() && !reopen.trim()) {
        return { ok: false, error: "freeze needs a reason or a reopen condition" };
      }
      return { ok: true, args: [why, reopen] };
    }
    case "reopen":
      return { ok: true, args: [str(body, "reason") ?? "", str(body, "priority") ?? "P2"] };
    case "priority": {
      const priority = str(body, "priority") ?? "";
      if (!priority.trim()) return { ok: false, error: "priority is required" };
      return { ok: true, args: [priority] };
    }
    case "epic": {
      const to = str(body, "to") ?? "";
      if (!to.trim()) return { ok: false, error: "epic target is required" };
      return { ok: true, args: [to] };
    }
  }
}

/**
 * Run one allowlisted console action through the shared board commands. The
 * import is lazy so the pure auth/parse tests do not load the Prisma client.
 */
export async function runConsoleAction(
  action: ConsoleAction,
  project: string,
  id: string,
  args: unknown[],
  actor: string
): Promise<unknown> {
  const commands = await import("@/lib/board");
  switch (action) {
    case "queue":
      return commands.queue(project, id, actor);
    case "take":
      return commands.take(project, id, args[0] as string | undefined, actor);
    case "archive":
      return commands.archive(project, id, args[0] as string | undefined, actor);
    case "freeze":
      return commands.freeze(project, id, String(args[0] ?? ""), String(args[1] ?? ""), actor);
    case "reopen":
      return commands.reopen(project, id, String(args[0] ?? ""), String(args[1] ?? "P2"), actor);
    case "priority":
      return commands.setPriority(project, id, String(args[0] ?? ""), actor);
    case "epic":
      return commands.setEpic(project, id, String(args[0] ?? ""), actor);
  }
}

/** Injectable side effects so the write wrapper is unit-testable without a DB. */
export interface ConsoleWriteDeps {
  ensure?: (project: string, name: string) => Promise<unknown>;
  snapshot?: (project: string) => Promise<unknown>;
  publish?: (project: string, action: string, id: string, actor: string) => void;
}

/**
 * The console equivalent of `handleWrite`: authenticate via the console gate,
 * provision the token's project on first write, run the mutation, publish one
 * change event, and return the refreshed board alongside the result.
 */
export async function handleConsoleWrite(
  request: Request,
  action: string,
  run: (ctx: Ctx) => Promise<unknown>,
  deps: ConsoleWriteDeps = {}
): Promise<NextResponse> {
  const auth = requireConsoleProject(request);
  if (auth instanceof NextResponse) return auth;

  const ensure =
    deps.ensure ?? (async (project: string, name: string) => (await import("@/lib/board")).ensureProject(project, name));
  const snapshot = deps.snapshot ?? (async (project: string) => (await import("@/lib/board")).board(project));
  const emit = deps.publish ?? publish;

  try {
    const ctx: Ctx = { project: auth.project, actor: (request.headers.get("x-actor") ?? "").trim() };
    await ensure(ctx.project, ctx.project);
    const result = await run(ctx);
    emit(ctx.project, action, "", ctx.actor);
    const refreshed = await snapshot(ctx.project);
    return NextResponse.json({ ok: true, result, board: refreshed });
  } catch (error) {
    const { status, body } = errorResponse(error);
    return NextResponse.json(body, { status });
  }
}
