import { isOverdue, poTotal, signedQuantity, type InventoryDashboard, type Movement, type MovementKind, type PoActivity, type PoStatus, type PoSummary, type PurchaseOrder, type StockLevel, type Supplier } from "../../../domain/inventory";
import { GuardrailError, NotFoundError } from "../../../domain/errors";
import type { InventoryRepository, NewProduct, NewPurchaseOrder } from "../../../domain/ports/persistence/inventory-repository";

// Stands in for Neon in the Workers-runtime tests (DATABASE_FOR_TESTS=memory),
// with the same rules as the SQL: everything keyed by company, stock on hand
// as the sum of movements, PO numbers per company, conditional status moves.
// Each company starts with the same small catalogue (db/seed.ts's sample).
// Test-only: it keeps rows in memory.

interface Product extends NewProduct {
  productId: number;
  supplierId: number | null;
}
interface Order {
  poNumber: string;
  supplierId: number;
  status: PoStatus;
  createdBy: string;
  approvedBy: string | null;
  expectedDate: string | null;
  note: string | null;
  createdAt: string;
  lines: Array<{ productId: number; quantity: number; unitCost: number }>;
  activity: PoActivity[];
}
interface Company {
  suppliers: Supplier[];
  products: Product[];
  movements: Array<Movement & { productId: number }>;
  orders: Order[];
  nextId: number;
}

const companies = new Map<string, Company>();

/** The sample catalogue every test company starts with. */
export const SAMPLE = {
  suppliers: [
    { name: "Andalus Foods", email: "orders@andalus.example", leadTimeDays: 5, termsNote: "Net 30. Free delivery over $500." },
    { name: "Valley Grains", email: "sales@valleygrains.example", leadTimeDays: 10, termsNote: "Net 15." },
  ],
  products: [
    { sku: "OIL-1L", name: "Olive Oil 1L", unit: "bottle", unitCost: 6.5, reorderPoint: 20, reorderQuantity: 48, supplier: "Andalus Foods", onHand: 12 },
    { sku: "RICE-5KG", name: "Basmati Rice 5kg", unit: "bag", unitCost: 9.8, reorderPoint: 10, reorderQuantity: 20, supplier: "Valley Grains", onHand: 35 },
    { sku: "FLOUR-2KG", name: "Bread Flour 2kg", unit: "bag", unitCost: 2.4, reorderPoint: 15, reorderQuantity: 30, supplier: "Valley Grains", onHand: 8 },
    { sku: "TOM-400", name: "Chopped Tomatoes 400g", unit: "tin", unitCost: 0.7, reorderPoint: 40, reorderQuantity: 96, supplier: "Andalus Foods", onHand: 120 },
  ],
} as const;

function seed(): Company {
  const c: Company = { suppliers: [], products: [], movements: [], orders: [], nextId: 1 };
  for (const s of SAMPLE.suppliers) c.suppliers.push({ supplierId: c.nextId++, ...s });
  for (const p of SAMPLE.products) {
    const product: Product = { productId: c.nextId++, sku: p.sku, name: p.name, unit: p.unit, unitCost: p.unitCost, reorderPoint: p.reorderPoint, reorderQuantity: p.reorderQuantity, supplierId: c.suppliers.find((s) => s.name === p.supplier)!.supplierId };
    c.products.push(product);
    c.movements.push({ productId: product.productId, at: new Date(0).toISOString(), kind: "count", quantity: p.onHand, reference: "opening stock", note: null, by: "seed" });
  }
  return c;
}

export class MemoryInventoryRepository implements InventoryRepository {
  constructor(private readonly organizationId: string) {}

  private get c(): Company {
    let c = companies.get(this.organizationId);
    if (!c) companies.set(this.organizationId, (c = seed()));
    return c;
  }

  private find(sku: string): Product | undefined {
    return this.c.products.find((p) => p.sku.toLowerCase() === sku.toLowerCase());
  }

  private supplierNamed(name: string): Supplier {
    const s = this.c.suppliers.find((x) => x.name.toLowerCase() === name.toLowerCase());
    if (!s) throw new NotFoundError(`No supplier named "${name}" in your company. list_suppliers shows them; add_supplier adds one.`);
    return s;
  }

  private level(p: Product): StockLevel {
    const onHand = this.c.movements.filter((m) => m.productId === p.productId).reduce((sum, m) => sum + m.quantity, 0);
    return {
      productId: p.productId,
      sku: p.sku,
      name: p.name,
      unit: p.unit,
      unitCost: p.unitCost,
      reorderPoint: p.reorderPoint,
      reorderQuantity: p.reorderQuantity,
      onHand,
      stockValue: Math.round(onHand * p.unitCost * 100) / 100,
      low: onHand <= p.reorderPoint,
      supplier: this.c.suppliers.find((s) => s.supplierId === p.supplierId)?.name ?? null,
    };
  }

  async listStock(f: { search?: string; lowOnly?: boolean; supplier?: string; limit: number }): Promise<StockLevel[]> {
    const q = f.search?.toLowerCase();
    return this.c.products
      .map((p) => this.level(p))
      .filter((l) => (!q || l.name.toLowerCase().includes(q) || l.sku.toLowerCase().includes(q)) && (!f.lowOnly || l.low) && (!f.supplier || l.supplier?.toLowerCase() === f.supplier.toLowerCase()))
      .sort((a, b) => Number(b.low) - Number(a.low) || a.name.localeCompare(b.name))
      .slice(0, f.limit);
  }

  async product(sku: string) {
    const p = this.find(sku);
    if (!p) return null;
    const recent = this.c.movements.filter((m) => m.productId === p.productId).slice(-10).reverse().map(({ productId: _id, ...m }) => m);
    return { ...this.level(p), recent };
  }

  async addProduct(p: NewProduct): Promise<StockLevel> {
    const existing = this.find(p.sku);
    if (existing) throw new GuardrailError(`A product with SKU ${p.sku} already exists (${existing.name}). Use update_product to change it.`);
    const supplierId = p.supplierName ? this.supplierNamed(p.supplierName).supplierId : null;
    const product: Product = { ...p, productId: this.c.nextId++, supplierId };
    this.c.products.push(product);
    return this.level(product);
  }

  async updateProduct(sku: string, c: Partial<Pick<NewProduct, "name" | "unitCost" | "reorderPoint" | "reorderQuantity" | "supplierName">>): Promise<StockLevel> {
    const p = this.find(sku);
    if (!p) throw new NotFoundError(`No product with SKU ${sku} in your company.`);
    if (c.supplierName !== undefined) p.supplierId = this.supplierNamed(c.supplierName).supplierId;
    Object.assign(p, Object.fromEntries(Object.entries({ name: c.name, unitCost: c.unitCost, reorderPoint: c.reorderPoint, reorderQuantity: c.reorderQuantity }).filter(([, v]) => v !== undefined)));
    return this.level(p);
  }

  async recordMovement(m: { sku: string; kind: MovementKind; quantity: number; reference?: string; note?: string; userId: string }) {
    const p = this.find(m.sku);
    if (!p) throw new NotFoundError(`No product with SKU ${m.sku} in your company. list_stock shows the SKUs.`);
    const { onHand } = this.level(p);
    const change = m.kind === "count" ? m.quantity - onHand : signedQuantity(m.kind, m.quantity);
    if (change === 0) return { onHand, product: p.name };
    if (onHand + change < 0) throw new GuardrailError(`That would take ${p.name} below zero (${onHand} on hand). Check the quantity, or record a count instead.`);
    this.c.movements.push({ productId: p.productId, at: new Date().toISOString(), kind: m.kind, quantity: change, reference: m.reference ?? null, note: m.note ?? null, by: m.userId });
    return { onHand: onHand + change, product: p.name };
  }

  async suppliers(): Promise<Supplier[]> {
    return [...this.c.suppliers].sort((a, b) => a.name.localeCompare(b.name));
  }

  async addSupplier(s: Omit<Supplier, "supplierId">): Promise<Supplier> {
    if (this.c.suppliers.some((x) => x.name.toLowerCase() === s.name.toLowerCase())) throw new GuardrailError(`There's already a supplier named "${s.name}".`);
    const supplier = { supplierId: this.c.nextId++, ...s };
    this.c.suppliers.push(supplier);
    return supplier;
  }

  private view(o: Order): PurchaseOrder {
    const supplier = this.c.suppliers.find((s) => s.supplierId === o.supplierId)!;
    const lines = o.lines.map((l) => {
      const p = this.c.products.find((x) => x.productId === l.productId)!;
      return { sku: p.sku, name: p.name, quantity: l.quantity, unitCost: l.unitCost, lineTotal: Math.round(l.quantity * l.unitCost * 100) / 100 };
    });
    return { poNumber: o.poNumber, supplier: supplier.name, supplierEmail: supplier.email, status: o.status, createdBy: o.createdBy, approvedBy: o.approvedBy, expectedDate: o.expectedDate, note: o.note, createdAt: o.createdAt, lines, total: poTotal(lines), activity: [...o.activity] };
  }

  async createPurchaseOrder(po: NewPurchaseOrder): Promise<PurchaseOrder> {
    const supplier = this.supplierNamed(po.supplierName);
    const lines = po.lines.map((l) => {
      const p = this.find(l.sku);
      if (!p) throw new NotFoundError(`No product with SKU ${l.sku} in your company. list_stock shows the SKUs.`);
      return { productId: p.productId, quantity: l.quantity, unitCost: l.unitCost ?? p.unitCost };
    });
    const expected = new Date(`${po.today}T00:00:00Z`);
    expected.setUTCDate(expected.getUTCDate() + supplier.leadTimeDays);
    const order: Order = {
      poNumber: `PO-${1001 + this.c.orders.length}`,
      supplierId: supplier.supplierId,
      status: "submitted",
      createdBy: po.userId,
      approvedBy: null,
      expectedDate: expected.toISOString().slice(0, 10),
      note: po.note ?? null,
      createdAt: new Date().toISOString(),
      lines,
      activity: [{ at: new Date().toISOString(), event: "submitted", actor: po.userId, detail: null }],
    };
    this.c.orders.push(order);
    return this.view(order);
  }

  async listPurchaseOrders(f: { status?: PoStatus; limit: number }): Promise<PoSummary[]> {
    return [...this.c.orders]
      .reverse()
      .filter((o) => !f.status || o.status === f.status)
      .slice(0, f.limit)
      .map((o) => {
        const v = this.view(o);
        return { poNumber: v.poNumber, supplier: v.supplier, status: v.status, total: v.total, createdAt: v.createdAt, expectedDate: v.expectedDate, lines: v.lines.length };
      });
  }

  private order(poNumber: string): Order | undefined {
    return this.c.orders.find((o) => o.poNumber === poNumber.toUpperCase());
  }

  async purchaseOrder(poNumber: string): Promise<PurchaseOrder | null> {
    const o = this.order(poNumber);
    return o ? this.view(o) : null;
  }

  async transition(poNumber: string, from: readonly PoStatus[], to: PoStatus, activity: Omit<PoActivity, "at">, approvedBy?: string): Promise<PurchaseOrder | null> {
    const o = this.order(poNumber);
    if (!o || !from.includes(o.status)) return null;
    o.status = to;
    if (approvedBy) o.approvedBy = approvedBy;
    o.activity.push({ at: new Date().toISOString(), ...activity });
    return this.view(o);
  }

  async receive(poNumber: string, from: readonly PoStatus[], userId: string): Promise<PurchaseOrder | null> {
    const o = this.order(poNumber);
    if (!o || !from.includes(o.status)) return null;
    o.status = "received";
    for (const l of o.lines) this.c.movements.push({ productId: l.productId, at: new Date().toISOString(), kind: "receipt", quantity: l.quantity, reference: o.poNumber, note: null, by: userId });
    o.activity.push({ at: new Date().toISOString(), event: "received", actor: userId, detail: null });
    return this.view(o);
  }

  async addActivity(poNumber: string, activity: Omit<PoActivity, "at">): Promise<void> {
    this.order(poNumber)?.activity.push({ at: new Date().toISOString(), ...activity });
  }

  async dashboard(today: string): Promise<InventoryDashboard> {
    const levels = this.c.products.map((p) => this.level(p));
    const orders = this.c.orders.map((o) => this.view(o));
    return {
      stockValue: Math.round(levels.reduce((s, l) => s + l.stockValue, 0) * 100) / 100,
      products: levels.length,
      lowCount: levels.filter((l) => l.low).length,
      awaitingApproval: orders.filter((o) => o.status === "submitted").length,
      overdue: orders.filter((o) => isOverdue(o, today)).length,
      low: levels.filter((l) => l.low).sort((a, b) => a.onHand - a.reorderPoint - (b.onHand - b.reorderPoint)).slice(0, 10),
      recentMovements: this.c.movements
        .slice(-8)
        .reverse()
        .map(({ productId, ...m }) => {
          const p = this.c.products.find((x) => x.productId === productId)!;
          return { ...m, sku: p.sku, name: p.name };
        }),
    };
  }
}
