import fs from "node:fs";
import path from "node:path";
import { NextResponse } from "next/server";
import { requireConsoleProject } from "@/lib/console-auth";
import { projectRoot } from "@/lib/projects";
import { normalizeFeatureId } from "@/lib/console-orchestrator";
import { readFeatureArtifacts } from "@/lib/agent-loop-artifacts";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Best-effort worktree lookup from the orchestrator journal; containment is
 *  re-verified inside `readFeatureArtifacts`. */
function worktreeHintFor(root: string, feature: string): string | null {
  try {
    const raw = fs.readFileSync(path.join(root, ".serve", "orchestrator", "state.json"), "utf8");
    const parsed = JSON.parse(raw) as { jobs?: Record<string, { feature?: string; worktree?: string | null }> };
    for (const job of Object.values(parsed?.jobs ?? {})) {
      if (typeof job?.feature === "string" && job.feature.toUpperCase() === feature) {
        if (typeof job.worktree === "string" && job.worktree.trim()) return job.worktree.trim();
      }
    }
  } catch {
    /* journal absent or malformed — fall back to standard sibling worktree */
  }
  return null;
}

/** Read-only feature artifacts drill-down (F-173, ADR 0002 §2). */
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
    return NextResponse.json({ error: "Local feature artifacts are unavailable in a deployed environment." }, { status: 403 });
  }

  const url = new URL(request.url);
  const feature = normalizeFeatureId(url.searchParams.get("feature"));
  if (!feature) {
    return NextResponse.json({ error: "A valid feature id (F-<number>) is required." }, { status: 400 });
  }

  try {
    const payload = readFeatureArtifacts(root, feature, {
      worktreeHint: worktreeHintFor(root, feature),
    });
    if (!payload) {
      return NextResponse.json({ error: "A valid feature id (F-<number>) is required." }, { status: 400 });
    }
    return NextResponse.json(payload, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("Agent loop artifacts error:", error);
    return NextResponse.json({ error: "Server error" }, { status: 500 });
  }
}
