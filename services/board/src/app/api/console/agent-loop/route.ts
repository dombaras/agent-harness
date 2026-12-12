import { NextResponse } from "next/server";
import { requireConsoleProject } from "@/lib/console-auth";
import { projectRoot } from "@/lib/projects";
import { readAgentLoop, type FactoryBoardRow } from "@/lib/agent-loop";
import { board } from "@/lib/board";
import type { BacklogBoard } from "@/lib/types";
import { NotFoundError } from "@/lib/errors";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Board rows the factory may admit; mirrors the CLI factory view's eligibility.
 *  Queued rows are already allocated in the Development tab, so they are offered
 *  first; open rows follow, and rows already in progress come last. */
function factoryRows(value: BacklogBoard): FactoryBoardRow[] {
  return [
    ...value.queued.map((row) => ({
      id: row.id,
      task: row.task,
      priority: row.priority,
      kind: "queued",
      epic: row.epic,
      evidence: row.evidence,
    })),
    ...value.open.map((row) => ({
      id: row.id,
      task: row.task,
      priority: row.priority,
      kind: "open",
      epic: row.epic,
      evidence: row.evidence,
    })),
    ...value.inprogress.map((row) => ({
      id: row.id,
      task: row.task,
      priority: "?",
      kind: "inprogress",
      epic: row.epic,
      // In-progress rows carry no evidence field in the board shape; origin
      // matching for them falls back to the task text alone.
      evidence: "",
    })),
  ];
}

/** Token-gated, project-scoped agent-loop snapshot (ADR 0002 §2). */
export async function GET(request: Request) {
  const auth = requireConsoleProject(request);
  if (auth instanceof NextResponse) return auth;

  const root = projectRoot(auth.project);
  if (!root) {
    return NextResponse.json(
      { error: `No project root configured for ${auth.project}. Set BOARD_PROJECT_ROOTS or ~/.config/agent-harness/projects.json.` },
      { status: 400 }
    );
  }

  /* The board is the factory's front door. A board read failure degrades the
   * Intake station to "unavailable"; it never breaks the rest of the snapshot. */
  let rows: FactoryBoardRow[] | undefined;
  try {
    rows = factoryRows(await board(auth.project));
  } catch (error) {
    if (!(error instanceof NotFoundError)) console.error("Agent loop board read error:", error);
    rows = undefined;
  }

  try {
    return NextResponse.json(await readAgentLoop(root, { rows }));
  } catch (error) {
    console.error("Agent loop console error:", error);
    return NextResponse.json({ error: "Server error" }, { status: 500 });
  }
}
