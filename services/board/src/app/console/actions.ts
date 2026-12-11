"use server";

import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { projectForToken } from "@/lib/console-auth";

/**
 * Console token entry (F-136). The raw token is exchanged for an HttpOnly
 * `board_token` cookie and the browser lands on a token-less `/console`, so the
 * secret never stays in the URL, history, or client-side storage.
 *
 * Cookie posture (scope §4): HttpOnly, SameSite=Strict, Path=/ so it reaches
 * both `/console` and `/api/console/*`; Secure only when the request is HTTPS.
 */

const COOKIE_NAME = "board_token";
const COOKIE_MAX_AGE_SECONDS = 60 * 60 * 12;

async function isSecureRequest(): Promise<boolean> {
  const proto = (await headers()).get("x-forwarded-proto") ?? "";
  return proto.split(",")[0]?.trim().toLowerCase() === "https";
}

async function cookieOptions() {
  return {
    httpOnly: true,
    sameSite: "strict" as const,
    path: "/",
    secure: await isSecureRequest(),
  };
}

/** Validate a submitted token, store it in the cookie, redirect token-less. */
export async function setToken(formData: FormData): Promise<void> {
  const token = String(formData.get("token") ?? "").trim();
  if (!projectForToken(token)) redirect("/console?error=unknown-token");

  const jar = await cookies();
  jar.set(COOKIE_NAME, token, { ...(await cookieOptions()), maxAge: COOKIE_MAX_AGE_SECONDS });
  redirect("/console");
}

/** Switch token: drop the cookie and return to the token form. */
export async function clearToken(): Promise<void> {
  const jar = await cookies();
  jar.set(COOKIE_NAME, "", { ...(await cookieOptions()), maxAge: 0 });
  redirect("/console");
}
