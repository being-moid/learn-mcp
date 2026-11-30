import { env, waitUntil } from "cloudflare:workers";
import type { ServerEvent, ServerEventBus } from "@modelcontextprotocol/server";
import type { Principal } from "../../domain/entities/principal";
import { tenantObjectName } from "../../domain/tenant";
import { currentCaller } from "../context/request-context";

// The SDK's change-event seam, backed by the NotificationHub Durable Object
// (see hub.ts for why). The handler calls:
//   - subscribe(listener) inside a subscriptions/listen request, and
//   - publish(event) inside whichever request changed something
//     (via handler.notify.resourcesChanged()).

// One hub per caller, named by the tenant helper (tenantObjectName):
// org:<organizationId>:user:<userId>, so a change only
// concerns the user who made it; colleagues aren't pinged, and other
// organizations never are. (Step 05 has nothing that changes yet: the notes
// that published here are gone, and the sales tools only read. The hub stays
// so subscriptions/listen keeps working for when writes arrive in step 06.) The name
// comes from the verified Principal (via the request context), never from
// tool input.
export function hubName(principal: Principal): string | undefined {
  if (principal.kind !== "user") return undefined;
  return tenantObjectName({ orgId: principal.organizationId, userId: principal.userId });
}

/** The hub for the current caller, or undefined (no signed-in caller: nothing to do). */
function hubForCurrentCaller() {
  const caller = currentCaller();
  const name = caller && hubName(caller);
  return name ? env.NOTIFICATION_HUB.get(env.NOTIFICATION_HUB.idFromName(name)) : undefined;
}

function logError(where: string, err: unknown): void {
  console.warn(JSON.stringify({ eventBus: where, error: err instanceof Error ? err.message : String(err) }));
}

export class HubEventBus implements ServerEventBus {
  publish(event: ServerEvent): void {
    // publish() must return immediately, but the hub call is async. waitUntil
    // keeps the request alive until the hub has the event, even after the
    // tool's response has been sent.
    const hub = hubForCurrentCaller();
    if (!hub) return logError("publish", "no signed-in caller; notification dropped");
    waitUntil(hub.publish(event).catch((err) => logError("publish", err)));
  }

  subscribe(listener: (event: ServerEvent) => void): () => void {
    // Runs inside the listening request, so the stream it opens and reads
    // belongs to that request: no cross-request I/O. The hub is chosen now,
    // while the request's caller is known.
    const hub = hubForCurrentCaller();
    if (!hub) {
      logError("subscribe", "no signed-in caller; not subscribing");
      return () => {};
    }
    const abort = new AbortController();
    const read = async () => {
      const res = await hub.fetch("https://notification-hub/listen", { signal: abort.signal });
      const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
      let buffer = "";
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return;
        buffer += value;
        let newline: number;
        while ((newline = buffer.indexOf("\n")) >= 0) {
          const line = buffer.slice(0, newline);
          buffer = buffer.slice(newline + 1);
          if (line) listener(JSON.parse(line) as ServerEvent);
        }
      }
    };
    read().catch((err) => {
      if (!abort.signal.aborted) logError("subscribe", err);
    });
    // Unsubscribe: stop reading, which closes the stream; the hub then drops it.
    return () => abort.abort();
  }
}
