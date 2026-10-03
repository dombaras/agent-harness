import { NextRequest, NextResponse } from "next/server";
import { realtimeBus, type RealtimeEventPayload } from "@/lib/realtime-events";
import { requireSuperadmin } from "@/lib/auth";
import { serviceConfigured } from "@/lib/board-service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/*
 * SSE for the superadmin Development board. When the external board service is
 * configured, relay the SERVICE's stream (a board change made by an agent or
 * another operator reaches this dashboard too); otherwise use the in-process
 * event bus (the legacy file backend).
 */
export async function GET(request: NextRequest) {
  const auth = await requireSuperadmin(request);
  if (auth instanceof NextResponse) return auth;

  const encoder = new TextEncoder();

  const stream = new ReadableStream({
    async start(controller) {
      let isClosed = false;

      const sendEvent = (eventType: string, data: unknown) => {
        if (isClosed) return;
        try {
          controller.enqueue(encoder.encode(`event: ${eventType}\ndata: ${JSON.stringify(data)}\n\n`));
        } catch {
          isClosed = true;
        }
      };

      sendEvent("initial", { timestamp: new Date().toISOString() });

      const cleanups: Array<() => void> = [];

      // Always relay local (in-process) changes: writes through this app's route.
      cleanups.push(
        realtimeBus.subscribeGlobal((event: RealtimeEventPayload) => {
          if (event.type === "backlog_changed") sendEvent("backlog_changed", event.data);
        })
      );

      // With the service backend, also relay the service's own stream so changes
      // made outside this process (agents, other operators) show up.
      if (serviceConfigured()) {
        cleanups.push(relayServiceStream(request, sendEvent));
      }

      const pingInterval = setInterval(() => {
        sendEvent("ping", { time: new Date().toISOString() });
      }, 15000);

      request.signal.addEventListener("abort", () => {
        isClosed = true;
        clearInterval(pingInterval);
        for (const fn of cleanups) fn();
        try {
          controller.close();
        } catch {
          // Already closed
        }
      });
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform, must-revalidate",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}

/* Connect to the service's `/api/events` and forward `backlog_changed` frames.
 * Returns a cleanup that aborts the connection. Best-effort: a dropped service
 * stream just stops relaying (the periodic board refresh still converges). */
function relayServiceStream(request: NextRequest, sendEvent: (type: string, data: unknown) => void): () => void {
  const controller = new AbortController();
  const url = `${(process.env.BACKLOG_API_URL ?? "").replace(/\/+$/, "")}/api/events`;

  void (async () => {
    try {
      const res = await fetch(url, {
        headers: {
          Authorization: `Bearer ${process.env.BACKLOG_API_TOKEN}`,
          "X-Project": process.env.BACKLOG_PROJECT ?? "LibraryOS",
        },
        signal: controller.signal,
        cache: "no-store",
      });
      if (!res.ok || !res.body) return;
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        // Parse SSE frames from the service and forward `backlog_changed`.
        const frames = buffer.split("\n\n");
        buffer = frames.pop() ?? "";
        for (const frame of frames) {
          const eventLine = /^event:\s*(.+)$/m.exec(frame);
          const dataLine = /^data:\s*(.+)$/m.exec(frame);
          if (eventLine && dataLine && eventLine[1].trim() === "backlog_changed") {
            try {
              sendEvent("backlog_changed", JSON.parse(dataLine[1]));
            } catch {
              /* ignore malformed frame */
            }
          }
        }
      }
    } catch {
      /* aborted or service unreachable — stop relaying */
    }
  })();

  return () => controller.abort();
}
