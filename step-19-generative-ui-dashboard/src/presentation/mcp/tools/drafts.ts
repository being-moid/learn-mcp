import { z } from "zod";
import type { Draft } from "../../../domain/drafts";
import { defineTool } from "../tool-kit";

// A draft order kept across messages (step 11), in the user's own UserState
// Durable Object. Each user has one draft per company; nothing here takes a
// user or company. Write tools count towards the per-user rate limit.

const name = z.string().trim().min(1).max(100);
const draftOutput = z.object({
  customer: z.string().nullable(),
  lines: z.array(z.object({ product: z.string(), quantity: z.number() })),
  updatedAt: z.string().nullable(),
});

const describeDraft = (d: Draft) =>
  d.lines.length === 0
    ? "The draft is empty."
    : `Draft for ${d.customer ?? "(no customer yet)"}:\n${d.lines.map((l) => `- ${l.quantity} x ${l.product}`).join("\n")}`;

const addToDraftTool = defineTool({
  name: "add_to_draft",
  requires: "sales:write",
  title: "Add to the draft order",
  description:
    "Add a product and quantity to the user's draft order, which is kept between messages until they submit or clear it. " +
    "Adding a product already on the draft adds to its quantity. Give the customer's name the first time (or to change it). " +
    "Use it when the user builds an order bit by bit; when they give the whole order at once, create_order is simpler.",
  input: z.object({
    product: name.describe('The product\'s exact name, e.g. "Olive Oil 1L".'),
    quantity: z.number().int().min(1).max(1000).describe("How many, 1 to 1,000."),
    customer: name.optional().describe("The customer's exact name, if the user gave it."),
  }),
  output: draftOutput,
  // Changes the draft; a repeat adds the quantity again: not idempotent.
  hints: { readOnly: false, destructive: false, idempotent: false },
  run: async ({ product, quantity, customer }, _ctx, { drafts }) => {
    const draft = await drafts.add(product, quantity, customer);
    return { content: [{ type: "text", text: describeDraft(draft) }], structuredContent: draft };
  },
});

const viewDraftTool = defineTool({
  name: "view_draft",
  requires: "sales:write",
  title: "Show the draft order",
  description: "Show the user's draft order: the customer and each product and quantity. Use it before submitting, or when the user asks what's on it.",
  input: z.object({}),
  output: draftOutput,
  widget: "records-table",
  hints: { readOnly: true, destructive: false, idempotent: true },
  run: async (_args, _ctx, { drafts }) => {
    const draft = await drafts.view();
    return { content: [{ type: "text", text: describeDraft(draft) }], structuredContent: draft };
  },
});

const clearDraftTool = defineTool({
  name: "clear_draft",
  requires: "sales:write",
  title: "Clear the draft order",
  description: "Throw away the user's draft order. Confirm with the user first: the draft can't be recovered.",
  input: z.object({}),
  output: z.object({ cleared: z.boolean() }),
  hints: { readOnly: false, destructive: true, idempotent: true },
  confirm: async (_args, { drafts }) => {
    const draft = await drafts.view();
    return { summary: `This throws away the draft order (${draft.lines.length} line(s)${draft.customer ? ` for ${draft.customer}` : ""}); it can't be recovered.`, phrase: "CLEAR" };
  },
  run: async (_args, _ctx, { drafts }) => {
    await drafts.clear();
    return { content: [{ type: "text", text: "The draft order is cleared." }], structuredContent: { cleared: true } };
  },
});

const submitDraftTool = defineTool({
  name: "submit_draft",
  requires: "sales:write",
  title: "Submit the draft order",
  description:
    "Record the user's draft order as a real order, at today's list prices, then clear the draft. Show the draft (view_draft) and get the user's go-ahead first: each call records an order. " +
    "If recording fails, the draft is kept so it can be fixed and submitted again.",
  input: z.object({
    order_date: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .optional()
      .describe("The day of the order, YYYY-MM-DD, not in the future. Defaults to today."),
  }),
  output: z.object({
    orderNumber: z.string(),
    orderDate: z.string(),
    customer: z.string(),
    lines: z.array(z.object({ product: z.string(), quantity: z.number(), unitPrice: z.number(), lineTotal: z.number() })),
    total: z.number(),
  }),
  hints: { readOnly: false, destructive: false, idempotent: false },
  onFailure: "Tell the user the order was not recorded; the draft is still there.",
  run: async ({ order_date }, _ctx, { drafts }) => {
    const created = await drafts.submit(order_date);
    return {
      content: [{ type: "text", text: `Recorded ${created.orderNumber} for ${created.customer}, total $${created.total.toFixed(2)}. The draft is cleared.` }],
      structuredContent: created,
    };
  },
});

export const draftTools = [addToDraftTool, viewDraftTool, clearDraftTool, submitDraftTool];
