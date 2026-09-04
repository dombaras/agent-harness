import { NextRequest, NextResponse } from "next/server";
import { realtimeBus, type RealtimeEventPayload } from "@/lib/realtime-events";
import { requireSuperadmin } from "@/lib/auth";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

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

      const unsubscribe = realtimeBus.subscribeGlobal((event: RealtimeEventPayload) => {
        if (event.type === "backlog_changed") sendEvent("backlog_changed", event.data);
      });

      const pingInterval = setInterval(() => {
        sendEvent("ping", { time: new Date().toISOString() });
      }, 15000);

      request.signal.addEventListener("abort", () => {
        isClosed = true;
        clearInterval(pingInterval);
        unsubscribe();
        try {
          controller.close();
        } catch {
          // Already closed
        }
      });
    }
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform, must-revalidate",
      "Connection": "keep-alive",
      "X-Accel-Buffering": "no"
    }
  });
}
