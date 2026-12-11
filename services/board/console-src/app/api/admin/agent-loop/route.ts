import { NextResponse } from "next/server";
import { requireSuperadmin } from "@/lib/auth";
import { readAgentLoop } from "@/lib/agent-loop";
import { logServerError } from "@/lib/error-log";

/**
 * Superadmin agent-loop snapshot. The reader owns the contract and degrades to an
 * explicit "local telemetry unavailable" response (HTTP 200) on deployed
 * environments, so this handler does not 500 for missing developer artifacts.
 * The `catch` is a last-resort guard for an unexpected reader fault.
 */
export async function GET(request: Request) {
  const auth = await requireSuperadmin(request);
  if (auth instanceof NextResponse) return auth;
  try {
    return NextResponse.json(await readAgentLoop());
  } catch (error) {
    console.error("Agent loop API error:", error);
    void logServerError({ request, error, route: "/api/admin/agent-loop", status: 500, userId: auth.userId });
    return NextResponse.json({ error: "Server error" }, { status: 500 });
  }
}
