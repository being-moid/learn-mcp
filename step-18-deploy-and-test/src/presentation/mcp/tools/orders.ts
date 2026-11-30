import { z } from "zod";
import { SUMMARY_GROUPS, SUMMARY_GROUP_NAMES } from "../../../domain/sales";
import { defineTool } from "../tool-kit";

// Working with orders: page through them, total them, and record a new one.
// Like the step 05 tools, none takes SQL, a table or a company: every call
// runs for the signed-in user's company, inside one transaction with that
// company set for row-level security (forTenant). Responses are kept small:
// a page of orders, or the top rows of a summary, with a short text version.

const READ_ONLY = { readOnly: true, destructive: false, idempotent: true } as const;
const day = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD, e.g. 2026-10-01.")
  .refine((s) => !Number.isNaN(Date.parse(s)), "Not a real date.");
const name = z.string().trim().min(1).max(100);

const order = z.object({
  orderNumber: z.string(),
  orderDate: z.string(),
  customer: z.string(),
  lines: z.number(),
  units: z.number(),
  total: z.number(),
});

const listOrdersTool = defineTool({
  name: "list_orders",
  requires: "sales:read",
  title: "List orders",
  description:
    "Show the user's company's orders, newest first, one page at a time, as an interactive table in the chat (where the app supports it; otherwise as text): order number, date, customer, number of lines, units and total (US dollars). Use it when the user wants to see, browse or look up orders. " +
    "Narrow with from/to (inclusive dates), customer (part of the name) and product (orders containing a product whose name includes this). " +
    "If the result has nextCursor, more orders match: call again with the same filters and cursor set to it to get the next page. Only page further if the user wants more. " +
    "For totals use get_sales_summary instead of adding up pages. It only reads data.",
  input: z.object({
    from: day.optional().describe("First day included, YYYY-MM-DD."),
    to: day.optional().describe("Last day included, YYYY-MM-DD."),
    customer: name.optional().describe('Part of the customer\'s name, e.g. "Corner".'),
    product: name.optional().describe('Part of a product\'s name, e.g. "olive oil".'),
    limit: z.number().int().min(1).max(50).default(20).describe("Orders per page, 1 to 50. Defaults to 20."),
    cursor: z.string().max(200).optional().describe("nextCursor from the previous page, to continue. Omit for the first page."),
  }),
  output: z.object({ orders: z.array(order), nextCursor: z.string().optional() }),
  hints: READ_ONLY,
  widget: "orders-table",
  records: true,
  onFailure: "Tell the user the sales database can't be reached right now.",
  run: async (args, _ctx, { sales }) => {
    const page = await sales.listOrders(args);
    const orders = page.orders.map(({ orderId: _id, ...rest }) => rest); // the internal ID stays internal
    const text = orders.length
      ? `${orders.length} order(s)${page.nextCursor ? ", more available (pass nextCursor to continue)" : ""}:\n` +
        orders.map((o) => `- ${o.orderNumber} ${o.orderDate} ${o.customer}: ${o.lines} line(s), ${o.units} unit(s), $${o.total.toFixed(2)}`).join("\n")
      : "No orders match. Try a wider period or fewer filters.";
    return { content: [{ type: "text", text }], structuredContent: { orders, ...(page.nextCursor ? { nextCursor: page.nextCursor } : {}) } };
  },
});

const getSalesSummaryTool = defineTool({
  name: "get_sales_summary",
  requires: "sales:read",
  title: "Summarize sales",
  description:
    `Total the user's company's sales for a period (orders, units, revenue in US dollars), shown as a bar chart in the chat (where the app supports it; otherwise as text). Use it when the user wants totals, trends, a breakdown or a chart. Grouped one way:\n${Object.entries(SUMMARY_GROUPS)
      .map(([k, v]) => `- ${k}: ${v}`)
      .join("\n")}\n` +
    "It returns the period's grand total too, so never add rows up yourself. For product and customer, limit sets how many of the top groups come back. " +
    "For a specific question (inactive customers, price changes, largest orders) answer_business_question may fit better. It only reads data.",
  input: z.object({
    group_by: z.enum(SUMMARY_GROUP_NAMES).describe("How to group the totals."),
    from: day.optional().describe("First day included, YYYY-MM-DD."),
    to: day.optional().describe("Last day included, YYYY-MM-DD."),
    limit: z.number().int().min(1).max(50).default(10).describe("For product and customer: how many top groups, 1 to 50. Defaults to 10."),
  }),
  output: z.object({
    groupBy: z.string(),
    rows: z.array(z.object({ key: z.string(), orders: z.number(), units: z.number(), revenue: z.number() })),
    groups: z.number(),
    total: z.object({ orders: z.number(), units: z.number(), revenue: z.number() }),
  }),
  hints: READ_ONLY,
  widget: "sales-chart",
  onFailure: "Tell the user the sales database can't be reached right now.",
  run: async ({ group_by, from, to, limit }, _ctx, { sales }) => {
    const summary = await sales.summary(group_by, { from, to }, limit);
    const period = from || to ? ` (${from ?? "start"} to ${to ?? "now"})` : "";
    const shown = summary.rows.length < summary.groups ? `top ${summary.rows.length} of ${summary.groups}` : `${summary.groups}`;
    const text =
      `Sales by ${group_by}${period}: ${summary.total.orders} order(s), ${summary.total.units} unit(s), $${summary.total.revenue.toFixed(2)} in all. ` +
      `${shown} group(s):\n${summary.rows.map((r) => `- ${r.key}: ${r.orders} order(s), ${r.units} unit(s), $${r.revenue.toFixed(2)}`).join("\n")}`;
    return { content: [{ type: "text", text }], structuredContent: summary };
  },
});

const createOrderTool = defineTool({
  name: "create_order",
  requires: "sales:write",
  title: "Record an order",
  description:
    "Record a new order for one of the user's company's existing customers, with 1 to 20 lines of existing products. " +
    "Each line is charged at the product's current list price, which the order keeps even if the price changes later. " +
    "Use exact customer and product names (case doesn't matter); if you're unsure of a name, look it up first with list_orders or answer_business_question (best_customers, top_products). " +
    "It can't create new customers or products, or change or delete orders. Confirm the customer, products and quantities with the user before calling: each call records a new order.",
  input: z.object({
    customer: name.describe('The customer\'s exact name, e.g. "Corner Market".'),
    lines: z
      .array(
        z.object({
          product: name.describe('The product\'s exact name, e.g. "Olive Oil 1L".'),
          quantity: z.number().int().min(1).max(1000).describe("How many, 1 to 1,000."),
        }),
      )
      .min(1)
      .max(20)
      .describe("One line per product."),
    order_date: day.optional().describe("The day of the order, YYYY-MM-DD, not in the future. Defaults to today."),
  }),
  output: z.object({
    orderNumber: z.string(),
    orderDate: z.string(),
    customer: z.string(),
    lines: z.array(z.object({ product: z.string(), quantity: z.number(), unitPrice: z.number(), lineTotal: z.number() })),
    total: z.number(),
  }),
  // It adds a row and changes nothing that exists, so it isn't destructive;
  // a repeat call records a second order, so it isn't idempotent.
  hints: { readOnly: false, destructive: false, idempotent: false },
  onFailure: "Tell the user the order was not recorded and the sales database can't be reached right now; nothing was saved.",
  run: async ({ customer, lines, order_date }, _ctx, { sales }) => {
    const created = await sales.createOrder({ customer, lines, orderDate: order_date });
    const text =
      `Recorded ${created.orderNumber} for ${created.customer} on ${created.orderDate}, total $${created.total.toFixed(2)}:\n` +
      created.lines.map((l) => `- ${l.quantity} x ${l.product} at $${l.unitPrice.toFixed(2)} = $${l.lineTotal.toFixed(2)}`).join("\n");
    return { content: [{ type: "text", text }], structuredContent: created };
  },
});

const openOrderFormTool = defineTool({
  name: "open_order_form",
  requires: "sales:write",
  title: "Open the order form",
  description:
    "Open an order-entry form in the chat, listing the user's company's customers and products, so the user can pick the customer, products and quantities and record the order themselves. " +
    "Use it when the user wants to enter or place an order but hasn't given every detail, or asks for a form. When they've given the customer, products and quantities, create_order records it directly. " +
    "In an app without forms it returns the customer and product names as text.",
  input: z.object({
    customer: name.optional().describe("A customer to pre-select, if the user named one."),
  }),
  output: z.object({ customers: z.array(z.string()), products: z.array(z.object({ name: z.string(), listPrice: z.number() })) }),
  // It only reads (the form's own submit calls create_order).
  hints: READ_ONLY,
  widget: "order-form",
  onFailure: "Tell the user the order form can't be opened right now; they can still give the order details in the chat.",
  run: async (_args, _ctx, { sales }) => {
    const catalog = await sales.catalog();
    const text =
      `Order form opened with ${catalog.customers.length} customer(s) and ${catalog.products.length} product(s). ` +
      `Customers: ${catalog.customers.join(", ")}. Products: ${catalog.products.map((p) => `${p.name} (${p.listPrice.toFixed(2)})`).join(", ")}.`;
    return { content: [{ type: "text", text }], structuredContent: catalog };
  },
});

export const orderTools = [listOrdersTool, getSalesSummaryTool, createOrderTool, openOrderFormTool];
