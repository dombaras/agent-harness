import { body } from "@/lib/http";
import * as board from "@/lib/board";
import { handleConsoleWrite } from "@/lib/console-http";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Add a board row from the console (cookie-gated). */
export async function POST(request: Request) {
  return handleConsoleWrite(request, "add", async ({ project, actor }) => {
    const b = await body(request);
    return board.add(
      project,
      {
        task: String(b.task ?? ""),
        priority: b.priority ? String(b.priority) : undefined,
        evidence: b.evidence ? String(b.evidence) : undefined,
        epic: b.epic ? String(b.epic) : undefined,
        dependsOn: b.dependsOn ? String(b.dependsOn) : undefined,
        id: b.id ? String(b.id) : undefined,
      },
      actor
    );
  });
}
