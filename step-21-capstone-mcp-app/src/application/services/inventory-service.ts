import { can, type Membership } from "../../domain/entities/membership";
import { ForbiddenError, GuardrailError, NotFoundError } from "../../domain/errors";
import { canTransition, nextActions, PO_TRANSITIONS, suggestedQuantity, type MovementKind, type PoAction, type PoStatus, type PurchaseOrder, type StockLevel, type Supplier } from "../../domain/inventory";
import type { InventoryRepository, NewProduct } from "../../domain/ports/persistence/inventory-repository";
import type { Permission } from "../../domain/permissions";
import { tenantEnvelope, type TenantContext, type TenantEnvelope } from "../../domain/tenant";

// Stockroom Inventory's use cases (step 21), for the signed-in user's company.
// Every method checks the caller's permission (as it is now) before touching
// data; the repository is already scoped to the company; the purchase-order
// Workflow is told about each order and each decision.

/** The purchase-order Workflow (approval, sending, delivery), as the service drives it. */
export interface PurchaseOrderRuns {
  start(params: { envelope: TenantEnvelope; poNumber: string }): Promise<void>;
  /** Tells the order's run about a decision: approval, rejection, delivery or cancellation. */
  notify(poNumber: string, event: "approval" | "rejection" | "delivery" | "cancellation", actorId: string): Promise<void>;
}

export interface PoView extends PurchaseOrder {
  /** What the caller may do next with this order (the PO card's buttons). */
  nextActions: string[];
}

export interface ReorderGroup {
  supplier: string;
  leadTimeDays: number;
  lines: Array<{ sku: string; name: string; onHand: number; reorderPoint: number; quantity: number; unitCost: number }>;
}

export class InventoryService {
  constructor(
    private readonly repo: InventoryRepository,
    private readonly runs: PurchaseOrderRuns,
    private readonly tenant: TenantContext,
  ) {}

  private get caller(): Membership {
    return this.tenant.membership;
  }

  private need(permission: Permission): void {
    if (!can(this.caller, permission)) throw new ForbiddenError(permission);
  }

  private view(po: PurchaseOrder): PoView {
    return { ...po, nextActions: nextActions(po.status, { approve: can(this.caller, "purchasing:approve"), receive: can(this.caller, "inventory:write") }) };
  }

  // ---- Stock and products ----

  stock(filter: { search?: string; lowOnly?: boolean; supplier?: string; limit: number }): Promise<StockLevel[]> {
    this.need("inventory:read");
    return this.repo.listStock(filter);
  }

  async product(sku: string) {
    this.need("inventory:read");
    const p = await this.repo.product(sku);
    if (!p) throw new NotFoundError(`No product with SKU ${sku} in your company. list_stock shows the SKUs.`);
    return p;
  }

  addProduct(p: NewProduct): Promise<StockLevel> {
    this.need("products:manage");
    return this.repo.addProduct(p);
  }

  updateProduct(sku: string, changes: Parameters<InventoryRepository["updateProduct"]>[1]): Promise<StockLevel> {
    this.need("products:manage");
    return this.repo.updateProduct(sku, changes);
  }

  recordMovement(m: { sku: string; kind: MovementKind; quantity: number; reference?: string; note?: string }) {
    this.need("inventory:write");
    if (m.kind === "count" && m.quantity < 0) throw new GuardrailError("A count is how many there are: 0 or more.");
    if (m.kind !== "count" && m.quantity === 0) throw new GuardrailError("The quantity can't be 0.");
    return this.repo.recordMovement({ ...m, userId: this.caller.userId });
  }

  suppliers(): Promise<Supplier[]> {
    this.need("inventory:read");
    return this.repo.suppliers();
  }

  addSupplier(s: Omit<Supplier, "supplierId">): Promise<Supplier> {
    this.need("products:manage");
    return this.repo.addSupplier(s);
  }

  // ---- Purchasing ----

  /** What's low, grouped by preferred supplier, with suggested quantities: the reorder form's contents. */
  async reorderSuggestions(supplier?: string): Promise<{ groups: ReorderGroup[]; suppliers: string[] }> {
    this.need("purchasing:create");
    const [low, suppliers] = await Promise.all([this.repo.listStock({ lowOnly: true, supplier, limit: 50 }), this.repo.suppliers()]);
    const groups = new Map<string, ReorderGroup>();
    for (const l of low) {
      const name = l.supplier ?? "No preferred supplier";
      const s = suppliers.find((x) => x.name === l.supplier);
      if (!groups.has(name)) groups.set(name, { supplier: name, leadTimeDays: s?.leadTimeDays ?? 0, lines: [] });
      groups.get(name)!.lines.push({ sku: l.sku, name: l.name, onHand: l.onHand, reorderPoint: l.reorderPoint, quantity: suggestedQuantity(l), unitCost: l.unitCost });
    }
    return { groups: [...groups.values()], suppliers: suppliers.map((s) => s.name) };
  }

  async createPurchaseOrder(input: { supplier: string; lines: Array<{ sku: string; quantity: number; unitCost?: number }>; note?: string }, today: string): Promise<PoView> {
    this.need("purchasing:create");
    const skus = input.lines.map((l) => l.sku.toLowerCase());
    if (new Set(skus).size !== skus.length) throw new GuardrailError("Each product can appear once per order: combine the quantities.");
    const po = await this.repo.createPurchaseOrder({ supplierName: input.supplier, lines: input.lines, note: input.note, userId: this.caller.userId, today });
    // The Workflow takes it from here: waits for a manager, sends, waits for the delivery.
    await this.runs.start({ envelope: tenantEnvelope(this.tenant), poNumber: po.poNumber });
    return this.view(po);
  }

  listPurchaseOrders(filter: { status?: PoStatus; limit: number }) {
    this.need("inventory:read");
    return this.repo.listPurchaseOrders(filter);
  }

  async purchaseOrder(poNumber: string): Promise<PoView> {
    this.need("inventory:read");
    return this.view(await this.find(poNumber));
  }

  private async find(poNumber: string): Promise<PurchaseOrder> {
    const po = await this.repo.purchaseOrder(poNumber);
    if (!po) throw new NotFoundError(`No purchase order ${poNumber} in your company. list_purchase_orders shows them.`);
    return po;
  }

  private refuseFrom(action: PoAction, po: PurchaseOrder): never {
    throw new GuardrailError(`${po.poNumber} is ${po.status}, so it can't be ${PO_TRANSITIONS[action].to === "received" ? "received" : `${action}d`} (only from ${PO_TRANSITIONS[action].from.join(" or ")}).`);
  }

  /**
   * A manager approves a submitted order. Nobody approves their own order,
   * except the company's Owner (a one-person shop has no one else).
   */
  async approve(poNumber: string): Promise<PoView> {
    this.need("purchasing:approve");
    const po = await this.find(poNumber);
    if (!canTransition("approve", po.status)) this.refuseFrom("approve", po);
    if (po.createdBy === this.caller.userId && this.caller.role.builtin !== "owner") {
      throw new GuardrailError(`You created ${po.poNumber}, so another manager (or the Owner) must approve it.`);
    }
    const moved = await this.repo.transition(po.poNumber, PO_TRANSITIONS.approve.from, "approved", { event: "approved", actor: this.caller.userId, detail: null }, this.caller.userId);
    if (!moved) this.refuseFrom("approve", await this.find(poNumber));
    await this.runs.notify(po.poNumber, "approval", this.caller.userId);
    return this.view(moved);
  }

  async reject(poNumber: string, reason: string): Promise<PoView> {
    this.need("purchasing:approve");
    const po = await this.find(poNumber);
    if (!canTransition("reject", po.status)) this.refuseFrom("reject", po);
    const moved = await this.repo.transition(po.poNumber, PO_TRANSITIONS.reject.from, "rejected", { event: "rejected", actor: this.caller.userId, detail: reason });
    if (!moved) this.refuseFrom("reject", await this.find(poNumber));
    await this.runs.notify(po.poNumber, "rejection", this.caller.userId);
    return this.view(moved);
  }

  /** The delivery arrived: the order is received and each line is added to stock, once. */
  async receive(poNumber: string): Promise<PoView> {
    this.need("inventory:write");
    const po = await this.find(poNumber);
    if (!canTransition("receive", po.status)) this.refuseFrom("receive", po);
    const received = await this.repo.receive(po.poNumber, PO_TRANSITIONS.receive.from, this.caller.userId);
    if (!received) this.refuseFrom("receive", await this.find(poNumber));
    await this.runs.notify(po.poNumber, "delivery", this.caller.userId);
    return this.view(received);
  }

  /** What cancelling would do, for the confirmation; throws if it can't be cancelled. */
  async describeCancel(poNumber: string): Promise<{ summary: string; phrase: string }> {
    this.need("purchasing:approve");
    const po = await this.find(poNumber);
    if (!canTransition("cancel", po.status)) this.refuseFrom("cancel", po);
    return { summary: `This cancels ${po.poNumber} to ${po.supplier} (${po.lines.length} line(s), total ${po.total.toFixed(2)}), which is ${po.status}.`, phrase: po.poNumber };
  }

  async cancel(poNumber: string, reason?: string): Promise<PoView> {
    this.need("purchasing:approve");
    const po = await this.find(poNumber);
    if (!canTransition("cancel", po.status)) this.refuseFrom("cancel", po);
    const moved = await this.repo.transition(po.poNumber, PO_TRANSITIONS.cancel.from, "cancelled", { event: "cancelled", actor: this.caller.userId, detail: reason ?? null });
    if (!moved) this.refuseFrom("cancel", await this.find(poNumber));
    await this.runs.notify(po.poNumber, "cancellation", this.caller.userId);
    return this.view(moved);
  }

  dashboard(today: string) {
    this.need("inventory:read");
    return this.repo.dashboard(today);
  }
}
