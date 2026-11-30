import type { TenantEnvelope } from "./tenant";

// Events (io.modelcontextprotocol/events, beta, step 15): the server tells
// a client when something happens in the user's company, instead of the
// client asking every hour.
//
//   order.created            an order was recorded: its number, customer and total
//   sales.threshold_reached  the month's sales crossed the subscriber's threshold
//
// Payloads are small and carry identifiers and figures, never personal data
// (no emails, no addresses), and they are data for the model, not
// instructions. Every occurrence has an eventId, so a client that gets one
// twice can drop the copy.
//
// One log feeds both: each order.created records the month's running total
// as of that order, and a threshold event is the order that took the total
// from below the threshold to at or above it. Its eventId is derived from
// the order's, so every path that finds it (a poll, a webhook) names it the
// same way.

export const EVENTS_EXTENSION = "io.modelcontextprotocol/events";

export type EventName = "order.created" | "sales.threshold_reached";

export interface OrderCreatedData {
  orderNumber: string;
  customer: string;
  total: number;
  orderDate: string;
  /** "YYYY-MM": the month the order counts towards. */
  month: string;
  /** The company's sales for that month, up to and including this order. */
  monthTotal: number;
}

export interface ThresholdReachedData {
  month: string;
  total: number;
  threshold: number;
  orderNumber: string;
}

/** One logged event (company_events). */
export interface LoggedEvent {
  seq: number;
  eventId: string;
  name: "order.created";
  data: OrderCreatedData;
  occurredAt: string;
}

/** What a client receives (the spec's EventOccurrence). */
export interface EventOccurrence {
  eventId: string;
  name: EventName;
  timestamp: string;
  data: OrderCreatedData | ThresholdReachedData;
  cursor?: string | null;
}

/** A queue message: the event as published by create_order, before it's logged. */
export interface EventMessage {
  envelope: TenantEnvelope;
  eventId: string;
  name: "order.created";
  data: Omit<OrderCreatedData, "month" | "monthTotal">;
  occurredAt: string;
}

/** What subscribing to each event can take (its inputSchema), checked by parseArguments. */
export interface EventArguments {
  /** order.created: only orders at or above this total. */
  min_total?: number;
  /** sales.threshold_reached: the monthly sales figure to watch for. */
  threshold?: number;
}

export const EVENT_TYPES = [
  {
    name: "order.created",
    description:
      "Fires when an order is recorded in the user's company (by create_order, submit_draft or the order form). It carries the order number, customer name and total, not the customer's contact details. " +
      "A model receiving it might show the orders table (list_orders) or check the month with get_sales_summary.",
    delivery: ["poll", "webhook"],
    inputSchema: {
      type: "object",
      properties: { min_total: { type: "number", minimum: 0, description: "Only orders at or above this total." } },
      additionalProperties: false,
    },
    payloadSchema: {
      type: "object",
      properties: {
        orderNumber: { type: "string" },
        customer: { type: "string" },
        total: { type: "number" },
        orderDate: { type: "string", format: "date" },
        month: { type: "string" },
        monthTotal: { type: "number" },
      },
      required: ["orderNumber", "customer", "total", "orderDate", "month", "monthTotal"],
    },
  },
  {
    name: "sales.threshold_reached",
    description:
      "Fires once a month, when the user's company's sales for the month first reach the threshold the subscriber chose. " +
      "A model receiving it might start the month's report (generate_sales_report, a task) or show the sales chart.",
    delivery: ["poll", "webhook"],
    inputSchema: {
      type: "object",
      properties: { threshold: { type: "number", exclusiveMinimum: 0, description: "The monthly sales figure to watch for, in the company's currency." } },
      required: ["threshold"],
      additionalProperties: false,
    },
    payloadSchema: {
      type: "object",
      properties: { month: { type: "string" }, total: { type: "number" }, threshold: { type: "number" }, orderNumber: { type: "string" } },
      required: ["month", "total", "threshold", "orderNumber"],
    },
  },
] as const;

export function isEventName(name: unknown): name is EventName {
  return EVENT_TYPES.some((t) => t.name === name);
}

/** Checks subscription arguments against the event's inputSchema; throws RangeError with why. */
export function parseArguments(name: EventName, raw: unknown): EventArguments {
  const args = (raw ?? {}) as Record<string, unknown>;
  if (typeof args !== "object" || Array.isArray(args)) throw new RangeError("arguments must be an object");
  const allowed = name === "order.created" ? ["min_total"] : ["threshold"];
  const extra = Object.keys(args).filter((k) => !allowed.includes(k));
  if (extra.length) throw new RangeError(`unknown argument(s) for ${name}: ${extra.join(", ")}`);
  if (name === "sales.threshold_reached") {
    if (typeof args.threshold !== "number" || !(args.threshold > 0)) throw new RangeError("sales.threshold_reached needs a positive threshold");
    return { threshold: args.threshold };
  }
  if (args.min_total !== undefined && (typeof args.min_total !== "number" || args.min_total < 0)) throw new RangeError("min_total must be a number of 0 or more");
  return args.min_total === undefined ? {} : { min_total: args.min_total };
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/** The occurrences one logged order produces for one subscription (none, or one). */
export function occurrencesFor(name: EventName, args: EventArguments, event: LoggedEvent): EventOccurrence[] {
  if (name === "order.created") {
    if (args.min_total !== undefined && event.data.total < args.min_total) return [];
    return [{ eventId: event.eventId, name, timestamp: event.occurredAt, data: event.data }];
  }
  const threshold = args.threshold!;
  const before = round2(event.data.monthTotal - event.data.total);
  if (!(event.data.monthTotal >= threshold && before < threshold)) return [];
  return [
    {
      eventId: `${event.eventId}~threshold-${threshold}`,
      name,
      timestamp: event.occurredAt,
      data: { month: event.data.month, total: event.data.monthTotal, threshold, orderNumber: event.data.orderNumber },
    },
  ];
}

/** Cursors are positions in the company's event log: "seq:<n>". Opaque to clients, checked on the way in. */
export function encodeCursor(seq: number): string {
  return `seq:${seq}`;
}

export function decodeCursor(cursor: string): number {
  const m = /^seq:(\d{1,15})$/.exec(cursor);
  if (!m) throw new RangeError("not a cursor this server gave");
  return Number(m[1]);
}
