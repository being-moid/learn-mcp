import { z } from "zod";
import type { Draft } from "../../../domain/drafts";
import { defineTool } from "../tool-kit";

// The purchase-order draft (step 21, extra 1): built over several messages,
// kept in the user's own Durable Object until it's submitted or cleared.

const sku = z.string().trim().regex(/^[A-Za-z0-9._-]{1,40}$/, "A SKU, e.g. OIL-1L.");
const draftOut = z.object({ supplier: z.string().nullable(), lines: z.array(z.object({ sku: z.string(), quantity: z.number() })), updatedAt: z.string().nullable() });
const describe = (d: Draft) =>
  d.lines.length ? `Draft${d.supplier ? ` for ${d.supplier}` : ""}: ${d.lines.map((l) => `${l.quantity} x ${l.sku}`).join(", ")}.` : "The draft is empty.";

const addToDraftTool = defineTool({
  name: "add_to_po_draft",
  requires: "purchasing:create",
  title: "Add to the purchase-order draft",
  description:
    "Add a product (by SKU) and quantity to the user's purchase-order draft, which they build over several messages; a product already on it gets the quantity added. " +
    "The supplier defaults to the first product's preferred supplier. Use it when the user is putting an order together bit by bit; when they give the whole order at once, create_purchase_order is simpler.",
  input: z.object({
    sku,
    quantity: z.number().int().min(1).max(100000),
    supplier: z.string().trim().min(1).max(100).optional().describe("The supplier, if the user named one."),
  }),
  output: draftOut,
  hints: { readOnly: false, destructive: false, idempotent: false },
  widget: "records-table",
  run: async (a, _ctx, { poDraft }) => {
    const d = await poDraft.add(a.sku, a.quantity, a.supplier);
    return { content: [{ type: "text", text: describe(d) }], structuredContent: d };
  },
});

const setDraftLineTool = defineTool({
  name: "set_po_draft_quantity",
  requires: "purchasing:create",
  title: "Change a draft line",
  description: "Set the quantity of a product already on the purchase-order draft ('make the oil 12'); 0 removes it.",
  input: z.object({ sku, quantity: z.number().int().min(0).max(100000) }),
  output: draftOut,
  hints: { readOnly: false, destructive: false, idempotent: true },
  widget: "records-table",
  run: async (a, _ctx, { poDraft }) => {
    const d = await poDraft.setQuantity(a.sku, a.quantity);
    return { content: [{ type: "text", text: describe(d) }], structuredContent: d };
  },
});

const viewDraftTool = defineTool({
  name: "view_po_draft",
  requires: "purchasing:create",
  title: "Show the purchase-order draft",
  description: "Show the user's purchase-order draft: the supplier and each product and quantity. Use it before submitting, or when the user asks what's on it. It only reads.",
  input: z.object({}),
  output: draftOut,
  hints: { readOnly: true, destructive: false, idempotent: true },
  widget: "records-table",
  run: async (_a, _ctx, { poDraft }) => {
    const d = await poDraft.view();
    return { content: [{ type: "text", text: describe(d) }], structuredContent: d };
  },
});

const submitDraftTool = defineTool({
  name: "submit_po_draft",
  requires: "purchasing:create",
  title: "Submit the purchase-order draft",
  description: "Submit the user's purchase-order draft as a purchase order for a manager's approval, shown as the purchase-order card, and clear the draft.",
  input: z.object({ note: z.string().trim().max(500).optional() }),
  hints: { readOnly: false, destructive: false, idempotent: false },
  widget: "po-card",
  records: true,
  run: async (a, _ctx, { poDraft }) => {
    const { supplierEmail: _e, ...po } = await poDraft.submit(new Date().toISOString().slice(0, 10), a.note);
    return { content: [{ type: "text", text: `Submitted ${po.poNumber} to ${po.supplier} for approval: ${po.lines.length} line(s), total ${po.total.toFixed(2)}.` }], structuredContent: po };
  },
});

const clearDraftTool = defineTool({
  name: "clear_po_draft",
  requires: "purchasing:create",
  title: "Clear the purchase-order draft",
  description: "Throw away the user's purchase-order draft.",
  input: z.object({}),
  hints: { readOnly: false, destructive: true, idempotent: true },
  confirm: async (_a, { poDraft }) => {
    const d = await poDraft.view();
    return d.lines.length ? { summary: `This throws away your draft (${d.lines.length} line(s)${d.supplier ? ` for ${d.supplier}` : ""}).`, phrase: "CLEAR" } : null;
  },
  run: async (_a, _ctx, { poDraft }) => {
    await poDraft.clear();
    return { content: [{ type: "text", text: "The draft is cleared." }], structuredContent: { cleared: true } };
  },
});

export const draftTools = [addToDraftTool, setDraftLineTool, viewDraftTool, submitDraftTool, clearDraftTool];
