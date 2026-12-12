import { NextResponse } from "next/server";
import { projectForToken } from "./console-auth";

/**
 * One-click console handoff. A harness-managed app's superadmin links here
 * with its project token from `BOARD_TOKENS`, so the operator lands in the
 * console already signed in — no token search, copy, or paste.
 *
 * The raw token is exchanged for the HttpOnly `board_token` cookie and the
 * redirect target never carries the secret. `view` is whitelisted so the link
 * can land straight on the agentic loop.
 */

const VIEWS = new Set(["board", "testing", "loop"]);

function isSecure(request: Request): boolean {
  const proto = (request.headers.get("x-forwarded-proto") ?? "").split(",")[0]?.trim().toLowerCase();
  return proto === "https";
}

export function consoleHandoff(request: Request): NextResponse {
  const url = new URL(request.url);
  const token = (url.searchParams.get("token") ?? "").trim();
  const requested = (url.searchParams.get("view") ?? "").trim().toLowerCase();
  const view = VIEWS.has(requested) ? requested : "loop";

  if (!projectForToken(token)) {
    return NextResponse.redirect(new URL("/console?error=unknown-token", url.origin), { status: 303 });
  }

  const response = NextResponse.redirect(new URL(`/console?view=${view}`, url.origin), { status: 303 });
  response.cookies.set("board_token", token, {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    secure: isSecure(request),
    maxAge: 60 * 60 * 12,
  });
  response.headers.set("Cache-Control", "no-store");
  response.headers.set("Referrer-Policy", "no-referrer");
  return response;
}
