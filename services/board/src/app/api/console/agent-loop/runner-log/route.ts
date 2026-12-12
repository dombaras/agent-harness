import { NextResponse } from "next/server";
import { requireConsoleProject } from "@/lib/console-auth";
import { projectRoot } from "@/lib/projects";
import { clampRunnerLogLines, readRunnerLogTail } from "@/lib/agent-loop-log";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Read-only bounded tail of `.serve/orchestrator/runner.log` (F-173, ADR 0002 §2). */
export async function GET(request: Request) {
  const auth = requireConsoleProject(request);
  if (auth instanceof NextResponse) return auth;

  const root = projectRoot(auth.project);
  if (!root) {
    return NextResponse.json(
      { error: `No project root configured for ${auth.project}. Set BOARD_PROJECT_ROOTS or ~/.config/agent-harness/projects.json.` },
      { status: 400 },
    );
  }
  if (process.env.VERCEL) {
    return NextResponse.json({ error: "Local runner log is unavailable in a deployed environment." }, { status: 403 });
  }

  const url = new URL(request.url);
  const lines = clampRunnerLogLines(url.searchParams.get("lines"));

  try {
    return NextResponse.json(readRunnerLogTail(root, lines), {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    console.error("Agent loop runner-log error:", error);
    return NextResponse.json({ error: "Server error" }, { status: 500 });
  }
}
