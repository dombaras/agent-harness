"use client";

/** Credentialed fetch for the console's own APIs (F-136). The console token
 *  travels as the HttpOnly `board_token` cookie, so every call is same-origin
 *  and sends cookies implicitly — the client never handles the raw token. */
export function consoleFetch(path: string, init: RequestInit = {}): Promise<Response> {
  return fetch(path, { ...init, cache: "no-store", credentials: "same-origin" });
}

export async function readJson<T>(response: Response): Promise<T> {
  const payload = (await response.json().catch(() => ({}))) as T & { error?: string };
  if (!response.ok) throw new Error(payload.error || `Request failed (${response.status})`);
  return payload;
}

/** Poll a snapshot while the tab is visible; refresh once on focus/re-show. */
export function startVisibilityPoll(options: { intervalMs: number; poll: () => void }): () => void {
  let timer: number | null = null;

  const stop = () => {
    if (timer !== null) {
      window.clearInterval(timer);
      timer = null;
    }
  };
  const start = () => {
    stop();
    timer = window.setInterval(options.poll, options.intervalMs);
  };
  const onVisibility = () => {
    if (document.visibilityState === "visible") {
      options.poll();
      start();
    } else {
      stop();
    }
  };
  const onFocus = () => options.poll();

  if (document.visibilityState === "visible") start();
  document.addEventListener("visibilitychange", onVisibility);
  window.addEventListener("focus", onFocus);
  return () => {
    stop();
    document.removeEventListener("visibilitychange", onVisibility);
    window.removeEventListener("focus", onFocus);
  };
}
