import { z } from "zod";
import { defineTool } from "../tool-kit";

// The fallback for apps without the Events extension (step 15): the same
// events, read on request from the company's log.
const listRecentEventsTool = defineTool({
  name: "list_recent_events",
  requires: "sales:read",
  title: "List recent events",
  description:
    "List the latest things that happened in the user's company (new orders, with each order's month-to-date sales), newest first. " +
    "Use it when the user asks what's new or whether a monthly target was reached; apps that support MCP events get these as they happen instead.",
  input: z.object({ limit: z.number().int().min(1).max(50).default(10).describe("How many events, 1 to 50. Defaults to 10.") }),
  output: z.object({
    events: z.array(z.object({ eventId: z.string(), name: z.string(), occurredAt: z.string(), orderNumber: z.string(), customer: z.string(), total: z.number(), month: z.string(), monthTotal: z.number() })),
  }),
  widget: "records-table",
  hints: { readOnly: true, destructive: false, idempotent: true },
  records: true,
  run: async ({ limit }, _ctx, { events }) => {
    const list = (await events.recent(limit)).map((e) => ({ eventId: e.eventId, name: e.name, occurredAt: e.occurredAt, ...e.data }));
    const text = list.length
      ? list.map((e) => `- ${e.occurredAt.slice(0, 16)} ${e.name}: ${e.orderNumber} for ${e.customer}, ${e.total.toFixed(2)} (month so far ${e.monthTotal.toFixed(2)})`).join("\n")
      : "No events yet.";
    return { content: [{ type: "text", text }], structuredContent: { events: list } };
  },
});

export const eventTools = [listRecentEventsTool];
