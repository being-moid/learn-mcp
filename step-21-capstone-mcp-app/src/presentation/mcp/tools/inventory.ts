import { z } from "zod";
import { MOVEMENT_KINDS } from "../../../domain/inventory";
import type { PoView } from "../../../application/services/inventory-service";
import { defineTool } from "../tool-kit";

// Stockroom Inventory's tools (step 21): stock, products, suppliers and
// purchase orders. None takes a company or user: every call runs for the
// signed-in user's company, under row-level security. Descriptions are
// written for the model, and name the screen each tool shows, so it picks the
// right one from what the user asked.

const READ_ONLY = { readOnly: true, destructive: false, idempotent: true } as const;
const sku = z.string().trim().regex(/^[A-Za-z0-9._-]{1,40}$/, "A SKU: letters, digits, dot, dash or underscore, e.g. OIL-1L.");
const name = z.string().trim().min(1).max(100);
const poNumber = z.string().trim().regex(/^PO-\d{4,}$/i, "A purchase order number, e.g. PO-1001.");
const today = () => new Date().toISOString().slice(0, 10);
const money = (n: number) => n.toFixed(2);

const level = z.object({
  sku: z.string(),
  name: z.string(),
  unit: z.string(),
  onHand: z.number(),
  reorderPoint: z.number(),
  reorderQuantity: z.number(),
  unitCost: z.number(),
  stockValue: z.number(),
  low: z.boolean(),
  supplier: z.string().nullable(),
});
const po = z.object({
  poNumber: z.string(),
  supplier: z.string(),
  status: z.string(),
  createdBy: z.string(),
  approvedBy: z.string().nullable(),
  expectedDate: z.string().nullable(),
  note: z.string().nullable(),
  createdAt: z.string(),
  lines: z.array(z.object({ sku: z.string(), name: z.string(), quantity: z.number(), unitCost: z.number(), lineTotal: z.number() })),
  total: z.number(),
  activity: z.array(z.object({ at: z.string(), event: z.string(), actor: z.string(), detail: z.string().nullable() })),
  nextActions: z.array(z.string()),
});

const levelOut = ({ productId: _id, ...l }: { productId: number } & z.infer<typeof level>) => l;
const poOut = ({ supplierEmail: _e, ...p }: PoView) => p; // the supplier's email stays on the server
const poText = (p: PoView) =>
  `${p.poNumber} to ${p.supplier}: ${p.status}, ${p.lines.length} line(s), total ${money(p.total)}${p.expectedDate ? `, expected ${p.expectedDate}` : ""}.\n` +
  p.lines.map((l) => `- ${l.sku} ${l.name}: ${l.quantity} at ${money(l.unitCost)}`).join("\n") +
  (p.nextActions.length ? `\nNext: ${p.nextActions.join(", ")}.` : "");

const listStockTool = defineTool({
  name: "list_stock",
  requires: "inventory:read",
  title: "Show stock levels",
  description:
    "Show the company's products with how many are on hand, the reorder point and whether each is low, as the stock table screen (text where screens aren't supported). " +
    "Use it for 'what's running low?', 'how much rice do we have?', or browsing stock. Narrow with search (part of the name or SKU), low_only, or supplier. Low items come first. " +
    "For one product's history use get_product; to reorder use open_reorder_form. It only reads.",
  input: z.object({
    search: name.optional().describe('Part of a product name or SKU, e.g. "oil".'),
    low_only: z.boolean().default(false).describe("Only products at or below their reorder point."),
    supplier: name.optional().describe("Only products whose preferred supplier is this one (exact name)."),
    limit: z.number().int().min(1).max(100).default(50).describe("At most this many products, 1 to 100."),
  }),
  output: z.object({ products: z.array(level) }),
  hints: READ_ONLY,
  widget: "stock-table",
  records: true,
  run: async (args, _ctx, { inventory }) => {
    const products = (await inventory.stock({ search: args.search, lowOnly: args.low_only, supplier: args.supplier, limit: args.limit })).map(levelOut);
    const text = products.length
      ? products.map((p) => `- ${p.sku} ${p.name}: ${p.onHand} ${p.unit} on hand (reorder at ${p.reorderPoint})${p.low ? " LOW" : ""}`).join("\n")
      : "No products match.";
    return { content: [{ type: "text", text }], structuredContent: { products } };
  },
});

const getProductTool = defineTool({
  name: "get_product",
  requires: "inventory:read",
  title: "Show a product",
  description: "Show one product by SKU: stock on hand, value, reorder settings, preferred supplier and its last 10 stock movements (who, when, why). Use it when the user asks about one product's stock or history. It only reads.",
  input: z.object({ sku }),
  output: level.extend({ recent: z.array(z.object({ at: z.string(), kind: z.string(), quantity: z.number(), reference: z.string().nullable(), note: z.string().nullable(), by: z.string() })) }),
  hints: READ_ONLY,
  records: true,
  run: async ({ sku }, _ctx, { inventory }) => {
    const { productId: _id, ...p } = await inventory.product(sku);
    const text = `${p.sku} ${p.name}: ${p.onHand} ${p.unit} on hand, worth ${money(p.stockValue)}; reorder ${p.reorderQuantity} at ${p.reorderPoint}${p.supplier ? ` from ${p.supplier}` : ""}.\nRecent: ${p.recent.map((m) => `${m.at.slice(0, 10)} ${m.kind} ${m.quantity > 0 ? "+" : ""}${m.quantity}${m.reference ? ` (${m.reference})` : ""}`).join("; ") || "none"}.`;
    return { content: [{ type: "text", text }], structuredContent: p };
  },
});

const recordMovementTool = defineTool({
  name: "record_stock_movement",
  requires: "inventory:write",
  title: "Record a stock movement",
  description:
    "Change a product's stock: kind 'sale' (stock out), 'receipt' (stock in, not from a purchase order), 'adjustment' (a signed correction, e.g. -2 broken) or 'count' (how many there are now, after counting; the difference is recorded). " +
    "For a purchase order's delivery use receive_purchase_order instead. It returns the new quantity on hand.",
  input: z.object({
    sku,
    kind: z.enum(MOVEMENT_KINDS as [string, ...string[]]).describe("sale, receipt, adjustment or count."),
    quantity: z.number().int().min(-100000).max(100000).describe("How many. For count: how many there are now. For adjustment: plus or minus."),
    reference: z.string().trim().max(60).optional().describe("What it relates to, e.g. an invoice number or 'weekly count'."),
    note: z.string().trim().max(300).optional().describe("Why, in a few words."),
  }),
  output: z.object({ product: z.string(), onHand: z.number() }),
  hints: { readOnly: false, destructive: false, idempotent: false },
  run: async (args, _ctx, { inventory }) => {
    const r = await inventory.recordMovement({ sku: args.sku, kind: args.kind as (typeof MOVEMENT_KINDS)[number], quantity: args.quantity, reference: args.reference, note: args.note });
    return { content: [{ type: "text", text: `${r.product}: ${r.onHand} on hand now.` }], structuredContent: r };
  },
});

const addProductTool = defineTool({
  name: "add_product",
  requires: "products:manage",
  title: "Add a product",
  description: "Add a product to the company's catalogue: SKU, name, unit, unit cost, reorder point, reorder quantity and preferred supplier. It starts with 0 on hand: record a count or receipt to set its stock. Managers only.",
  input: z.object({
    sku,
    name,
    unit: z.string().trim().min(1).max(20).default("each").describe('How it\'s counted, e.g. "bottle", "bag", "each".'),
    unit_cost: z.number().min(0).max(1_000_000).describe("What one unit costs to buy."),
    reorder_point: z.number().int().min(0).max(100000).default(0).describe("Reorder when stock falls to this or below."),
    reorder_quantity: z.number().int().min(1).max(100000).default(1).describe("How many to order at a time."),
    supplier: name.optional().describe("The preferred supplier's exact name."),
  }),
  output: level,
  hints: { readOnly: false, destructive: false, idempotent: false },
  run: async (a, _ctx, { inventory }) => {
    const p = levelOut(await inventory.addProduct({ sku: a.sku, name: a.name, unit: a.unit, unitCost: a.unit_cost, reorderPoint: a.reorder_point, reorderQuantity: a.reorder_quantity, supplierName: a.supplier }));
    return { content: [{ type: "text", text: `Added ${p.sku} ${p.name}.` }], structuredContent: p };
  },
});

const updateProductTool = defineTool({
  name: "update_product",
  requires: "products:manage",
  title: "Change a product",
  description: "Change a product's name, unit cost, reorder point, reorder quantity or preferred supplier (only the fields given). Managers only.",
  input: z.object({
    sku,
    name: name.optional(),
    unit_cost: z.number().min(0).max(1_000_000).optional(),
    reorder_point: z.number().int().min(0).max(100000).optional(),
    reorder_quantity: z.number().int().min(1).max(100000).optional(),
    supplier: name.optional().describe("The new preferred supplier's exact name."),
  }),
  output: level,
  hints: { readOnly: false, destructive: false, idempotent: true },
  run: async (a, _ctx, { inventory }) => {
    const p = levelOut(await inventory.updateProduct(a.sku, { name: a.name, unitCost: a.unit_cost, reorderPoint: a.reorder_point, reorderQuantity: a.reorder_quantity, supplierName: a.supplier }));
    return { content: [{ type: "text", text: `Updated ${p.sku}: reorder ${p.reorderQuantity} at ${p.reorderPoint}, cost ${money(p.unitCost)}.` }], structuredContent: p };
  },
});

const supplierOut = z.object({ name: z.string(), email: z.string().nullable(), leadTimeDays: z.number(), termsNote: z.string().nullable() });

const listSuppliersTool = defineTool({
  name: "list_suppliers",
  requires: "inventory:read",
  title: "List suppliers",
  description: "List the company's suppliers with their email, lead time in days and terms. Use it when the user asks who supplies what, or before ordering from a supplier whose exact name isn't known. It only reads.",
  input: z.object({}),
  output: z.object({ suppliers: z.array(supplierOut) }),
  hints: READ_ONLY,
  records: true,
  run: async (_a, _ctx, { inventory }) => {
    const suppliers = (await inventory.suppliers()).map(({ supplierId: _id, ...s }) => s);
    return { content: [{ type: "text", text: suppliers.map((s) => `- ${s.name}: ${s.leadTimeDays} day(s) lead time${s.termsNote ? `; ${s.termsNote}` : ""}`).join("\n") || "No suppliers yet." }], structuredContent: { suppliers } };
  },
});

const addSupplierTool = defineTool({
  name: "add_supplier",
  requires: "products:manage",
  title: "Add a supplier",
  description: "Add a supplier: name, ordering email, lead time in days and payment or delivery terms. Managers only.",
  input: z.object({
    name,
    email: z.string().trim().email().max(254).optional(),
    lead_time_days: z.number().int().min(0).max(120).default(7),
    terms: z.string().trim().max(500).optional().describe('E.g. "Net 30. Free delivery over $500."'),
  }),
  output: supplierOut,
  hints: { readOnly: false, destructive: false, idempotent: false },
  run: async (a, _ctx, { inventory }) => {
    const { supplierId: _id, ...s } = await inventory.addSupplier({ name: a.name, email: a.email ?? null, leadTimeDays: a.lead_time_days, termsNote: a.terms ?? null });
    return { content: [{ type: "text", text: `Added supplier ${s.name}.` }], structuredContent: s };
  },
});

const openReorderFormTool = defineTool({
  name: "open_reorder_form",
  requires: "purchasing:create",
  title: "Open the reorder form",
  description:
    "Open the reorder form screen: the products at or below their reorder point, grouped by preferred supplier, with suggested quantities the user can change before submitting (the form calls create_purchase_order). " +
    "Use it when the user wants to reorder, restock or 'order what's low'. When they've already said exactly what to order from whom, create_purchase_order is quicker. Without screens it lists the suggestions as text.",
  input: z.object({ supplier: name.optional().describe("Only this supplier's low products.") }),
  output: z.object({
    groups: z.array(z.object({ supplier: z.string(), leadTimeDays: z.number(), lines: z.array(z.object({ sku: z.string(), name: z.string(), onHand: z.number(), reorderPoint: z.number(), quantity: z.number(), unitCost: z.number() })) })),
    suppliers: z.array(z.string()),
  }),
  hints: READ_ONLY,
  widget: "reorder-form",
  records: true,
  run: async ({ supplier }, _ctx, { inventory }) => {
    const r = await inventory.reorderSuggestions(supplier);
    const text = r.groups.length
      ? r.groups.map((g) => `${g.supplier}:\n${g.lines.map((l) => `- ${l.sku} ${l.name}: ${l.onHand} on hand, order ${l.quantity}`).join("\n")}`).join("\n")
      : "Nothing is at or below its reorder point.";
    return { content: [{ type: "text", text: `Reorder form opened.\n${text}` }], structuredContent: r };
  },
});

const createPoTool = defineTool({
  name: "create_purchase_order",
  requires: "purchasing:create",
  title: "Create a purchase order",
  description:
    "Create and submit a purchase order to one supplier, with products (by SKU) and quantities; unit costs default to each product's cost. It's submitted for a manager's approval and shown as the purchase-order card. " +
    "Staff and managers can create orders; only a manager approves them (approve_purchase_order).",
  input: z.object({
    supplier: name.describe("The supplier's exact name (list_suppliers)."),
    lines: z.array(z.object({ sku, quantity: z.number().int().min(1).max(100000), unit_cost: z.number().min(0).max(1_000_000).optional() })).min(1).max(30),
    note: z.string().trim().max(500).optional().describe("A note for the approver or supplier."),
  }),
  output: po,
  hints: { readOnly: false, destructive: false, idempotent: false },
  widget: "po-card",
  records: true,
  run: async (a, _ctx, { inventory }) => {
    const p = await inventory.createPurchaseOrder({ supplier: a.supplier, lines: a.lines.map((l) => ({ sku: l.sku, quantity: l.quantity, unitCost: l.unit_cost })), note: a.note }, today());
    return { content: [{ type: "text", text: `Submitted for approval. ${poText(p)}` }], structuredContent: poOut(p) };
  },
});

const listPosTool = defineTool({
  name: "list_purchase_orders",
  requires: "inventory:read",
  title: "List purchase orders",
  description: "List the company's purchase orders, newest first: number, supplier, status, lines, total and expected date. Filter by status (submitted = waiting for approval). For one order's card use get_purchase_order. It only reads.",
  input: z.object({
    status: z.enum(["submitted", "approved", "sent", "received", "cancelled", "rejected"]).optional(),
    limit: z.number().int().min(1).max(50).default(20),
  }),
  output: z.object({ orders: z.array(z.object({ poNumber: z.string(), supplier: z.string(), status: z.string(), lines: z.number(), total: z.number(), createdAt: z.string(), expectedDate: z.string().nullable() })) }),
  hints: READ_ONLY,
  records: true,
  run: async (a, _ctx, { inventory }) => {
    const orders = await inventory.listPurchaseOrders({ status: a.status, limit: a.limit });
    return { content: [{ type: "text", text: orders.map((o) => `- ${o.poNumber} ${o.supplier}: ${o.status}, ${money(o.total)}`).join("\n") || "No purchase orders." }], structuredContent: { orders } };
  },
});

function poTool(def: { name: string; title: string; description: string; requires: "inventory:read" | "inventory:write" | "purchasing:approve"; readOnly: boolean; run: (n: string, inventory: import("../../../application/services/inventory-service").InventoryService, extra: { reason?: string }) => Promise<PoView>; withReason?: boolean }) {
  return defineTool({
    name: def.name,
    requires: def.requires,
    title: def.title,
    description: def.description,
    input: def.withReason ? z.object({ po_number: poNumber, reason: z.string().trim().min(1).max(300).describe("Why, for the person who created it.") }) : z.object({ po_number: poNumber }),
    output: po,
    hints: def.readOnly ? READ_ONLY : { readOnly: false, destructive: false, idempotent: false },
    widget: "po-card",
    records: true,
    run: async (a, _ctx, { inventory }) => {
      const p = await def.run(a.po_number, inventory, { reason: (a as { reason?: string }).reason });
      return { content: [{ type: "text", text: poText(p) }], structuredContent: poOut(p) };
    },
  });
}

const getPoTool = poTool({
  name: "get_purchase_order",
  title: "Show a purchase order",
  description: "Show one purchase order as the purchase-order card: supplier, lines, total, status, its history (submitted, reminders, approved, sent, received) and what the user can do next. It only reads.",
  requires: "inventory:read",
  readOnly: true,
  run: (n, inventory) => inventory.purchaseOrder(n),
});

const approvePoTool = poTool({
  name: "approve_purchase_order",
  title: "Approve a purchase order",
  description: "Approve a submitted purchase order, so it's sent to the supplier. Managers only, and not an order they created themselves (the Owner may).",
  requires: "purchasing:approve",
  readOnly: false,
  run: (n, inventory) => inventory.approve(n),
});

const rejectPoTool = poTool({
  name: "reject_purchase_order",
  title: "Reject a purchase order",
  description: "Reject a submitted purchase order, with the reason for the person who created it. Managers only.",
  requires: "purchasing:approve",
  readOnly: false,
  withReason: true,
  run: (n, inventory, { reason }) => inventory.reject(n, reason!),
});

const receivePoTool = poTool({
  name: "receive_purchase_order",
  title: "Receive a delivery",
  description: "Record that a purchase order's delivery arrived: the order is marked received and every line is added to stock (once). Use it when the user says a delivery came in.",
  requires: "inventory:write",
  readOnly: false,
  run: (n, inventory) => inventory.receive(n),
});

const cancelPoTool = defineTool({
  name: "cancel_purchase_order",
  requires: "purchasing:approve",
  title: "Cancel a purchase order",
  description: "Cancel a purchase order that hasn't been received (submitted, approved or sent). Managers only.",
  input: z.object({ po_number: poNumber, reason: z.string().trim().max(300).optional() }),
  hints: { readOnly: false, destructive: true, idempotent: true },
  confirm: ({ po_number }, { inventory }) => inventory.describeCancel(po_number),
  records: true,
  run: async (a, _ctx, { inventory }) => {
    const p = await inventory.cancel(a.po_number, a.reason);
    return { content: [{ type: "text", text: `Cancelled. ${poText(p)}` }], structuredContent: poOut(p) };
  },
});

const dashboardTool = defineTool({
  name: "inventory_dashboard",
  requires: "inventory:read",
  title: "Show the inventory dashboard",
  description:
    "Show the stockroom at a glance as the dashboard screen: stock value, products at or below their reorder point, orders waiting for approval, overdue deliveries, the low-stock list and recent movements. " +
    "Use it for 'how's the stockroom?', 'morning summary' or an overview; for one list, the focused tool is better (list_stock, list_purchase_orders). It only reads.",
  input: z.object({}),
  output: z.object({
    stockValue: z.number(),
    products: z.number(),
    lowCount: z.number(),
    awaitingApproval: z.number(),
    overdue: z.number(),
    low: z.array(level),
    recentMovements: z.array(z.object({ at: z.string(), kind: z.string(), quantity: z.number(), reference: z.string().nullable(), note: z.string().nullable(), by: z.string(), sku: z.string(), name: z.string() })),
  }),
  hints: READ_ONLY,
  widget: "inventory-dashboard",
  records: true,
  run: async (_a, _ctx, { inventory }) => {
    const d = await inventory.dashboard(today());
    const out = { ...d, low: d.low.map(levelOut) };
    const text = `Stock value ${money(d.stockValue)} across ${d.products} products. ${d.lowCount} at or below reorder point${d.low.length ? ` (${d.low.map((l) => l.sku).join(", ")})` : ""}. ${d.awaitingApproval} order(s) waiting for approval, ${d.overdue} overdue.`;
    return { content: [{ type: "text", text }], structuredContent: out };
  },
});

export const inventoryTools = [
  dashboardTool,
  listStockTool,
  getProductTool,
  recordMovementTool,
  addProductTool,
  updateProductTool,
  listSuppliersTool,
  addSupplierTool,
  openReorderFormTool,
  createPoTool,
  listPosTool,
  getPoTool,
  approvePoTool,
  rejectPoTool,
  receivePoTool,
  cancelPoTool,
];
