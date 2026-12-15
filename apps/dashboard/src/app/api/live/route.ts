import { adminHeaders, gatewayUrl } from "@/lib/api";

export const dynamic = "force-dynamic";

/**
 * Passes the gateway's live event stream through to the browser, so the admin token stays on
 * the server. The browser's EventSource resends the last id it saw after a drop.
 */
export async function GET(request: Request): Promise<Response> {
  const incoming = new URL(request.url);
  const query = new URLSearchParams();
  for (const key of ["projectId", "sessionId"]) {
    const value = incoming.searchParams.get(key);
    if (value) query.set(key, value);
  }
  const headers = adminHeaders();
  headers.set("accept", "text/event-stream");
  const lastEventId = request.headers.get("last-event-id");
  if (lastEventId) headers.set("last-event-id", lastEventId);

  try {
    const upstream = await fetch(`${gatewayUrl()}/api/live?${query}`, {
      headers,
      cache: "no-store",
      signal: request.signal,
    });
    if (!upstream.ok || !upstream.body) {
      return new Response("The gateway's live stream isn't available.", { status: 502 });
    }
    return new Response(upstream.body, {
      headers: {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-cache, no-transform",
        "x-accel-buffering": "no",
      },
    });
  } catch {
    return new Response("The gateway isn't answering.", { status: 503 });
  }
}
