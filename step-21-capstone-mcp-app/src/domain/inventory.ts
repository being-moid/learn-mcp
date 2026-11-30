// Stockroom Inventory's business rules (step 21): products, stock, suppliers
// and purchase orders. Plain types and pure functions: the repositories store
// them, the service checks who may do what, and these decide what's valid.

export type MovementKind = "receipt" | "sale" | "adjustment" | "count";
export const MOVEMENT_KINDS: readonly MovementKind[] = ["receipt", "sale", "adjustment", "count"];

export type PoStatus = "submitted" | "approved" | "sent" | "received" | "cancelled" | "rejected";

export interface Supplier {
  supplierId: number;
  name: string;
  email: string | null;
  leadTimeDays: number;
  termsNote: string | null;
}

export interface StockLevel {
  productId: number;
  sku: string;
  name: string;
  unit: string;
  unitCost: number;
  reorderPoint: number;
  reorderQuantity: number;
  onHand: number;
  stockValue: number;
  low: boolean;
  supplier: string | null;
}

export interface Movement {
  at: string;
  kind: MovementKind;
  quantity: number;
  reference: string | null;
  note: string | null;
  by: string;
}

export interface PoLine {
  sku: string;
  name: string;
  quantity: number;
  unitCost: number;
  lineTotal: number;
}

export interface PoActivity {
  at: string;
  event: string;
  actor: string;
  detail: string | null;
}

export interface PurchaseOrder {
  poNumber: string;
  supplier: string;
  supplierEmail: string | null;
  status: PoStatus;
  createdBy: string;
  approvedBy: string | null;
  expectedDate: string | null;
  note: string | null;
  createdAt: string;
  lines: PoLine[];
  total: number;
  activity: PoActivity[];
}

export type PoSummary = Pick<PurchaseOrder, "poNumber" | "supplier" | "status" | "total" | "createdAt" | "expectedDate"> & { lines: number };

export interface InventoryDashboard {
  stockValue: number;
  products: number;
  lowCount: number;
  awaitingApproval: number;
  overdue: number;
  low: StockLevel[];
  recentMovements: Array<Movement & { sku: string; name: string }>;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

export function poTotal(lines: Array<Pick<PoLine, "quantity" | "unitCost">>): number {
  return round2(lines.reduce((sum, l) => sum + l.quantity * l.unitCost, 0));
}

/**
 * How much to reorder of a low product: its reorder quantity, or enough to
 * get back above the reorder point if that's more.
 */
export function suggestedQuantity(level: Pick<StockLevel, "onHand" | "reorderPoint" | "reorderQuantity">): number {
  return Math.max(level.reorderQuantity, level.reorderPoint - level.onHand + 1);
}

/** A movement's signed quantity: sales take stock out, receipts bring it in; adjustments and counts carry their own sign. */
export function signedQuantity(kind: MovementKind, quantity: number): number {
  if (kind === "sale") return -Math.abs(quantity);
  if (kind === "receipt") return Math.abs(quantity);
  return quantity;
}

/** Which statuses each action may start from: anything else is refused with the order's actual status. */
export const PO_TRANSITIONS = {
  approve: { from: ["submitted"], to: "approved" },
  reject: { from: ["submitted"], to: "rejected" },
  send: { from: ["approved"], to: "sent" },
  receive: { from: ["approved", "sent"], to: "received" },
  cancel: { from: ["submitted", "approved", "sent"], to: "cancelled" },
} as const satisfies Record<string, { from: readonly PoStatus[]; to: PoStatus }>;

export type PoAction = keyof typeof PO_TRANSITIONS;

export function canTransition(action: PoAction, status: PoStatus): boolean {
  return (PO_TRANSITIONS[action].from as readonly PoStatus[]).includes(status);
}

/** What the PO card offers next, given the order's status and what the caller may do. */
export function nextActions(status: PoStatus, may: { approve: boolean; receive: boolean }): string[] {
  const actions: string[] = [];
  if (may.approve && status === "submitted") actions.push("approve_purchase_order", "reject_purchase_order");
  if (may.receive && (status === "approved" || status === "sent")) actions.push("receive_purchase_order");
  if (may.approve && canTransition("cancel", status)) actions.push("cancel_purchase_order");
  return actions;
}

/** The order is overdue if it was sent (or approved) and its expected date has passed. */
export function isOverdue(po: Pick<PurchaseOrder, "status" | "expectedDate">, today: string): boolean {
  return (po.status === "approved" || po.status === "sent") && po.expectedDate !== null && po.expectedDate < today;
}

/** The expected delivery date: today plus the supplier's lead time. */
export function expectedDate(today: string, leadTimeDays: number): string {
  const d = new Date(`${today}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + leadTimeDays);
  return d.toISOString().slice(0, 10);
}
