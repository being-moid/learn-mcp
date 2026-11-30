import { ProtocolError, ProtocolErrorCode, type McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { Services } from "../../../composition";
import { ForbiddenError, GuardrailError } from "../../../domain/errors";
import { EVENTS_EXTENSION } from "../../../domain/events";

// The Events extension's methods (io.modelcontextprotocol/events, beta,
// step 15). Delivery by poll and webhook; push (a long-lived events/stream
// per subscription) isn't offered, so event types list ["poll", "webhook"].
// Every method acts for the caller's company only (EventService).

const ListParams = z.looseObject({ cursor: z.string().optional() });
const PollParams = z.looseObject({
  name: z.string(),
  arguments: z.record(z.string(), z.unknown()).optional(),
  cursor: z.string().nullable().optional(),
  maxEvents: z.number().int().positive().optional(),
});
const SubscribeParams = z.looseObject({
  name: z.string(),
  arguments: z.record(z.string(), z.unknown()).optional(),
  delivery: z.looseObject({ mode: z.string().optional(), url: z.string(), secret: z.string().optional() }),
  ttlMs: z.number().int().positive().nullable().optional(),
});

async function asProtocol<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    if (err instanceof GuardrailError) throw new ProtocolError(ProtocolErrorCode.InvalidParams, err.message);
    if (err instanceof ForbiddenError) throw new ProtocolError(-32003, err.message); // Forbidden
    throw err;
  }
}

export function registerEvents(server: McpServer, services: Services): void {
  server.server.registerCapabilities({ extensions: { [EVENTS_EXTENSION]: {} } });

  server.server.setRequestHandler("events/list", { params: ListParams }, async () => ({ resultType: "complete", events: await asProtocol(async () => services.events.list()) }));

  server.server.setRequestHandler("events/poll", { params: PollParams }, async (p) => ({
    resultType: "complete",
    ...(await asProtocol(() => services.events.poll(p.name, p.arguments, p.cursor ?? null, p.maxEvents))),
  }));

  server.server.setRequestHandler("events/subscribe", { params: SubscribeParams }, async (p) => ({
    resultType: "complete",
    ...(await asProtocol(() => services.events.subscribe(p))),
  }));

  server.server.setRequestHandler("events/unsubscribe", { params: SubscribeParams.partial({ delivery: true }).extend({ delivery: z.looseObject({ url: z.string() }) }) }, async (p) => {
    await asProtocol(() => services.events.unsubscribe(p));
    return { resultType: "complete" };
  });
}
