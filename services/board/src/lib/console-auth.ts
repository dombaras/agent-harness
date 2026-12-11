import { NextResponse } from "next/server";
import { tokenMap } from "@/lib/auth";

/**
 * Console token gate (ADR 0002 §2). The console never reuses product auth; it
 * accepts the same harness token the board API already trusts, from a bearer
 * header, the `x-console-token` header, a `?token=` query param, or the
 * `board_token` cookie set by the HTML console page.
 */

function tokenFrom(request: Request, url: URL): string | null {
  const header = request.headers.get("authorization") ?? "";
  const bearer = /^Bearer\s+(.+)$/i.exec(header.trim());
  if (bearer) return bearer[1].trim();

  const explicit = (request.headers.get("x-console-token") ?? "").trim();
  if (explicit) return explicit;

  const query = (url.searchParams.get("token") ?? "").trim();
  if (query) return query;

  const cookie = request.headers.get("cookie") ?? "";
  const match = /(?:^|;\s*)board_token=([^;]+)/.exec(cookie);
  if (match) {
    try {
      return decodeURIComponent(match[1].trim());
    } catch {
      return null;
    }
  }
  return null;
}

/** Resolve a project from a raw token; `null` when the token is unknown. */
export function projectForToken(token: string | null | undefined): string | null {
  if (!token) return null;
  return tokenMap().get(token.trim()) ?? null;
}

/** Resolve a request's project or return the 401/403 response to send. */
export function requireConsoleProject(request: Request): { project: string } | NextResponse {
  const url = new URL(request.url);
  const token = tokenFrom(request, url);
  if (!token) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const project = projectForToken(token);
  if (!project) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  return { project };
}
