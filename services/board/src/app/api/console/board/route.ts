import { NextResponse } from "next/server";
import { board } from "@/lib/board";
import { requireConsoleProject } from "@/lib/console-auth";
import { errorResponse } from "@/lib/errors";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Cookie-gated board snapshot for the console panels (F-136). */
export async function GET(request: Request) {
  const auth = requireConsoleProject(request);
  if (auth instanceof NextResponse) return auth;
  try {
    return NextResponse.json(await board(auth.project));
  } catch (error) {
    const { status, body } = errorResponse(error);
    return NextResponse.json(body, { status });
  }
}
