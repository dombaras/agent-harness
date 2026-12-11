import { NextResponse } from "next/server";
import { body } from "@/lib/http";
import { handleConsoleWrite, isConsoleAction, parseConsoleAction, runConsoleAction } from "@/lib/console-http";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * One cookie-gated dispatcher for the console's row transitions:
 * queue · take · archive · freeze · reopen · priority · epic.
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string; action: string }> }) {
  const { id, action } = await params;
  if (!isConsoleAction(action)) {
    return NextResponse.json({ error: `unknown action "${action}"` }, { status: 400 });
  }

  const b = await body(request);
  const parsed = parseConsoleAction(action, b);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });

  return handleConsoleWrite(request, action, ({ project, actor }) =>
    runConsoleAction(action, project, id, parsed.args, actor)
  );
}
