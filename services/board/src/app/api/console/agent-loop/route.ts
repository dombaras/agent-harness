import { NextResponse } from "next/server";
import { requireConsoleProject } from "@/lib/console-auth";
import { projectRoot } from "@/lib/projects";
import { readAgentLoop } from "@/lib/agent-loop";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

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
  try {
    return NextResponse.json(await readAgentLoop(root));
  } catch (error) {
    console.error("Agent loop console error:", error);
    return NextResponse.json({ error: "Server error" }, { status: 500 });
  }
}
