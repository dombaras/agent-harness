"use client";

/** Token-aware fetch for the console's own APIs (F-136). The console token is
 *  the same harness token the board API trusts; it travels as a bearer header
 *  so no cookie or product session is involved. */
export function consoleFetch(token: string, path: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set("Authorization", `Bearer ${token}`);
  return fetch(path, { ...init, cache: "no-store", headers });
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
