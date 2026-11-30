import type { InventoryDashboard, Movement, MovementKind, PoActivity, PoStatus, PoSummary, PurchaseOrder, StockLevel, Supplier } from "../../inventory";

// One company's inventory (built for that company only): every method runs
// inside forTenant, under row-level security, in Neon. The in-memory stand-in
// for tests follows the same rules.

export interface NewProduct {
  sku: string;
  name: string;
  unit: string;
  unitCost: number;
  reorderPoint: number;
  reorderQuantity: number;
  supplierName?: string;
}

export interface NewPurchaseOrder {
  supplierName: string;
  lines: Array<{ sku: string; quantity: number; unitCost?: number }>;
  note?: string;
  userId: string;
  today: string;
}

export interface InventoryRepository {
  listStock(filter: { search?: string; lowOnly?: boolean; supplier?: string; limit: number }): Promise<StockLevel[]>;
  product(sku: string): Promise<(StockLevel & { recent: Movement[] }) | null>;
  addProduct(product: NewProduct): Promise<StockLevel>;
  updateProduct(sku: string, changes: Partial<Pick<NewProduct, "name" | "unitCost" | "reorderPoint" | "reorderQuantity" | "supplierName">>): Promise<StockLevel>;
  /** Adds a movement and returns the new quantity on hand. */
  recordMovement(m: { sku: string; kind: MovementKind; quantity: number; reference?: string; note?: string; userId: string }): Promise<{ onHand: number; product: string }>;

  suppliers(): Promise<Supplier[]>;
  addSupplier(s: Omit<Supplier, "supplierId">): Promise<Supplier>;

  /** Creates a submitted order with the next PO number; unit costs default to the product's current cost. */
  createPurchaseOrder(po: NewPurchaseOrder): Promise<PurchaseOrder>;
  listPurchaseOrders(filter: { status?: PoStatus; limit: number }): Promise<PoSummary[]>;
  purchaseOrder(poNumber: string): Promise<PurchaseOrder | null>;
  /**
   * Moves the order from one of `from` to `to` (only if it's still in one of
   * them: a concurrent change wins once), records the activity, and returns
   * the order, or null if its status had moved on.
   */
  transition(poNumber: string, from: readonly PoStatus[], to: PoStatus, activity: Omit<PoActivity, "at">, approvedBy?: string): Promise<PurchaseOrder | null>;
  /** Marks the order received and adds a receipt movement per line, in one transaction; null if it wasn't receivable. */
  receive(poNumber: string, from: readonly PoStatus[], userId: string): Promise<PurchaseOrder | null>;
  addActivity(poNumber: string, activity: Omit<PoActivity, "at">): Promise<void>;

  dashboard(today: string): Promise<InventoryDashboard>;
}
