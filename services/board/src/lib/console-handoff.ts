import { NextResponse } from "next/server";
import { projectForToken } from "./console-auth";
import { itemSupportsView, normalizeConsoleItem, parseConsoleView } from "./console-url";

/**
 * One-click console handoff. A harness-managed app's superadmin links here
 * with its project token from `BOARD_TOKENS`, so the operator lands in the
 * console already signed in — no token search, copy, or paste.
 *
 * The raw token is exchanged for the HttpOnly `board_token` cookie and the
 * redirect target never carries the secret. `view` is whitelisted so the link
 * can land straight on the agentic loop, and a valid `item` survives the
 * exchange so a shared deep link still opens the same work item.
 */

const VIEWS = new Set(["board", "dev", "heal", "testing", "loop"]);

function isSecure(request: Request): boolean {
  const proto = (request.headers.get("x-forwarded-proto") ?? "").split(",")[0]?.trim().toLowerCase();
  return proto === "https";
}

/**
 * 303 with a RELATIVE `Location`, which the browser resolves against the host
 * it actually used. An absolute URL built from `request.url` can name another
 * host (Next reports `localhost` for a `127.0.0.1` request), and the host-only
 * `board_token` cookie set on the request host would then never reach the
 * redirected page — the operator lands on the token gate instead of the console.
 */
function redirectTo(location: string): NextResponse {
  const response = new NextResponse(null, { status: 303 });
  response.headers.set("Location", location);
  response.headers.set("Cache-Control", "no-store");
  response.headers.set("Referrer-Policy", "no-referrer");
  return response;
}

export function consoleHandoff(request: Request): NextResponse {
  const url = new URL(request.url);
  const token = (url.searchParams.get("token") ?? "").trim();
  const requested = (url.searchParams.get("view") ?? "").trim().toLowerCase();
  const view = VIEWS.has(requested) ? requested : "loop";
  const resolvedView = parseConsoleView(view);
  const item = resolvedView && itemSupportsView(resolvedView)
    ? normalizeConsoleItem(url.searchParams.get("item"))
    : null;

  if (!projectForToken(token)) {
    return redirectTo("/console?error=unknown-token");
  }

  const target = new URLSearchParams({ view });
  if (item) target.set("item", item);
  const response = redirectTo(`/console?${target.toString()}`);
  response.cookies.set("board_token", token, {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    secure: isSecure(request),
    maxAge: 60 * 60 * 12,
  });
  return response;
}
