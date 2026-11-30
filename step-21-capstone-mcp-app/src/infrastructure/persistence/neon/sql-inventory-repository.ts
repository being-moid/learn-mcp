import { poTotal, signedQuantity, type InventoryDashboard, type Movement, type MovementKind, type PoActivity, type PoStatus, type PoSummary, type PurchaseOrder, type StockLevel, type Supplier } from "../../../domain/inventory";
import { GuardrailError, NotFoundError } from "../../../domain/errors";
import type { InventoryRepository, NewProduct, NewPurchaseOrder } from "../../../domain/ports/persistence/inventory-repository";
import type { QueryFn, TenantDatabase } from "./tenant-database";

// Stockroom Inventory in Neon (db/migrations/0001_inventory.sql). Every
// method runs inside forTenant: one transaction, the company set for
// row-level security, as stockroom_app. org_id = $1 in each statement says
// the same thing in the SQL, so a query reads right even on its own. Values
// always go in as parameters.

const num = (v: unknown) => Number(v);
const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : new Date(String(v)).toISOString());
const day = (v: unknown) => (v === null || v === undefined ? null : v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10));

const LEVEL_COLUMNS = `l.product_id, l.sku, l.name, l.unit, l.unit_cost, l.reorder_point, l.reorder_quantity, l.on_hand, l.stock_value, l.low, s.name AS supplier`;
const LEVEL_FROM = `stock_levels l LEFT JOIN suppliers s ON s.org_id = l.org_id AND s.supplier_id = l.preferred_supplier_id`;

function toLevel(r: Record<string, unknown>): StockLevel {
  return {
    productId: num(r.product_id),
    sku: String(r.sku),
    name: String(r.name),
    unit: String(r.unit),
    unitCost: num(r.unit_cost),
    reorderPoint: num(r.reorder_point),
    reorderQuantity: num(r.reorder_quantity),
    onHand: num(r.on_hand),
    stockValue: num(r.stock_value),
    low: Boolean(r.low),
    supplier: r.supplier === null || r.supplier === undefined ? null : String(r.supplier),
  };
}

function toMovement(r: Record<string, unknown>): Movement {
  return { at: iso(r.created_at), kind: r.kind as MovementKind, quantity: num(r.quantity), reference: (r.reference as string | null) ?? null, note: (r.note as string | null) ?? null, by: String(r.created_by) };
}

function toSupplier(r: Record<string, unknown>): Supplier {
  return { supplierId: num(r.supplier_id), name: String(r.name), email: (r.email as string | null) ?? null, leadTimeDays: num(r.lead_time_days), termsNote: (r.terms_note as string | null) ?? null };
}

export class SqlInventoryRepository implements InventoryRepository {
  constructor(
    private readonly db: TenantDatabase,
    private readonly organizationId: string,
  ) {}

  private run<T>(work: (query: QueryFn) => Promise<T>): Promise<T> {
    return this.db.forTenant(this.organizationId, work);
  }

  private async supplierId(query: QueryFn, name: string): Promise<number> {
    const [s] = await query(`SELECT supplier_id FROM suppliers WHERE org_id = $1 AND lower(name) = lower($2)`, [this.organizationId, name]);
    if (!s) throw new NotFoundError(`No supplier named "${name}" in your company. list_suppliers shows them; add_supplier adds one.`);
    return num(s.supplier_id);
  }

  private async level(query: QueryFn, sku: string): Promise<StockLevel | null> {
    const [r] = await query(`SELECT ${LEVEL_COLUMNS} FROM ${LEVEL_FROM} WHERE l.org_id = $1 AND lower(l.sku) = lower($2)`, [this.organizationId, sku]);
    return r ? toLevel(r) : null;
  }

  listStock(filter: { search?: string; lowOnly?: boolean; supplier?: string; limit: number }): Promise<StockLevel[]> {
    return this.run(async (query) => {
      const rows = await query(
        `SELECT ${LEVEL_COLUMNS} FROM ${LEVEL_FROM}
          WHERE l.org_id = $1 AND l.active
            AND ($2::text IS NULL OR l.name ILIKE '%' || $2 || '%' OR l.sku ILIKE '%' || $2 || '%')
            AND (NOT $3::boolean OR l.low)
            AND ($4::text IS NULL OR lower(s.name) = lower($4))
          ORDER BY l.low DESC, l.name
          LIMIT $5`,
        [this.organizationId, filter.search ?? null, filter.lowOnly ?? false, filter.supplier ?? null, filter.limit],
      );
      return rows.map(toLevel);
    });
  }

  product(sku: string): Promise<(StockLevel & { recent: Movement[] }) | null> {
    return this.run(async (query) => {
      const level = await this.level(query, sku);
      if (!level) return null;
      const recent = await query(
        `SELECT kind, quantity, reference, note, created_by, created_at FROM stock_movements WHERE org_id = $1 AND product_id = $2 ORDER BY created_at DESC, movement_id DESC LIMIT 10`,
        [this.organizationId, level.productId],
      );
      return { ...level, recent: recent.map(toMovement) };
    });
  }

  addProduct(p: NewProduct): Promise<StockLevel> {
    return this.run(async (query) => {
      const supplier = p.supplierName ? await this.supplierId(query, p.supplierName) : null;
      const existing = await this.level(query, p.sku);
      if (existing) throw new GuardrailError(`A product with SKU ${p.sku} already exists (${existing.name}). Use update_product to change it.`);
      await query(
        `INSERT INTO products (org_id, sku, name, unit, unit_cost, reorder_point, reorder_quantity, preferred_supplier_id) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [this.organizationId, p.sku, p.name, p.unit, p.unitCost, p.reorderPoint, p.reorderQuantity, supplier],
      );
      return (await this.level(query, p.sku))!;
    });
  }

  updateProduct(sku: string, c: Partial<Pick<NewProduct, "name" | "unitCost" | "reorderPoint" | "reorderQuantity" | "supplierName">>): Promise<StockLevel> {
    return this.run(async (query) => {
      const current = await this.level(query, sku);
      if (!current) throw new NotFoundError(`No product with SKU ${sku} in your company.`);
      const supplier = c.supplierName === undefined ? undefined : await this.supplierId(query, c.supplierName);
      await query(
        `UPDATE products SET name = COALESCE($3, name), unit_cost = COALESCE($4, unit_cost), reorder_point = COALESCE($5, reorder_point),
                reorder_quantity = COALESCE($6, reorder_quantity), preferred_supplier_id = COALESCE($7, preferred_supplier_id)
          WHERE org_id = $1 AND product_id = $2`,
        [this.organizationId, current.productId, c.name ?? null, c.unitCost ?? null, c.reorderPoint ?? null, c.reorderQuantity ?? null, supplier ?? null],
      );
      return (await this.level(query, sku))!;
    });
  }

  recordMovement(m: { sku: string; kind: MovementKind; quantity: number; reference?: string; note?: string; userId: string }): Promise<{ onHand: number; product: string }> {
    return this.run(async (query) => {
      const level = await this.level(query, m.sku);
      if (!level) throw new NotFoundError(`No product with SKU ${m.sku} in your company. list_stock shows the SKUs.`);
      // A count says how many there ARE: it's stored as the difference, so the history stays a sum.
      const change = m.kind === "count" ? m.quantity - level.onHand : signedQuantity(m.kind, m.quantity);
      if (change === 0) return { onHand: level.onHand, product: level.name };
      if (level.onHand + change < 0) throw new GuardrailError(`That would take ${level.name} below zero (${level.onHand} on hand). Check the quantity, or record a count instead.`);
      await query(
        `INSERT INTO stock_movements (org_id, product_id, kind, quantity, reference, note, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [this.organizationId, level.productId, m.kind, change, m.reference ?? null, m.note ?? null, m.userId],
      );
      return { onHand: level.onHand + change, product: level.name };
    });
  }

  suppliers(): Promise<Supplier[]> {
    return this.run(async (query) => (await query(`SELECT * FROM suppliers WHERE org_id = $1 ORDER BY name`, [this.organizationId])).map(toSupplier));
  }

  addSupplier(s: Omit<Supplier, "supplierId">): Promise<Supplier> {
    return this.run(async (query) => {
      const [dup] = await query(`SELECT 1 FROM suppliers WHERE org_id = $1 AND lower(name) = lower($2)`, [this.organizationId, s.name]);
      if (dup) throw new GuardrailError(`There's already a supplier named "${s.name}".`);
      const [r] = await query(
        `INSERT INTO suppliers (org_id, name, email, lead_time_days, terms_note) VALUES ($1, $2, $3, $4, $5) RETURNING *`,
        [this.organizationId, s.name, s.email, s.leadTimeDays, s.termsNote],
      );
      return toSupplier(r!);
    });
  }

  private async loadPo(query: QueryFn, poNumber: string): Promise<PurchaseOrder | null> {
    const [po] = await query(
      `SELECT o.po_id, o.po_number, o.status, o.created_by, o.approved_by, o.expected_date, o.note, o.created_at, s.name AS supplier, s.email AS supplier_email
         FROM purchase_orders o JOIN suppliers s ON s.org_id = o.org_id AND s.supplier_id = o.supplier_id
        WHERE o.org_id = $1 AND o.po_number = $2`,
      [this.organizationId, poNumber.toUpperCase()],
    );
    if (!po) return null;
    const lines = (
      await query(
        `SELECT p.sku, p.name, l.quantity, l.unit_cost FROM purchase_order_lines l JOIN products p ON p.org_id = l.org_id AND p.product_id = l.product_id
          WHERE l.org_id = $1 AND l.po_id = $2 ORDER BY l.line_no`,
        [this.organizationId, po.po_id],
      )
    ).map((l) => ({ sku: String(l.sku), name: String(l.name), quantity: num(l.quantity), unitCost: num(l.unit_cost), lineTotal: Math.round(num(l.quantity) * num(l.unit_cost) * 100) / 100 }));
    const activity = (await query(`SELECT at, event, actor, detail FROM po_activity WHERE org_id = $1 AND po_id = $2 ORDER BY at`, [this.organizationId, po.po_id])).map(
      (a) => ({ at: iso(a.at), event: String(a.event), actor: String(a.actor), detail: (a.detail as string | null) ?? null }),
    );
    return {
      poNumber: String(po.po_number),
      supplier: String(po.supplier),
      supplierEmail: (po.supplier_email as string | null) ?? null,
      status: po.status as PoStatus,
      createdBy: String(po.created_by),
      approvedBy: (po.approved_by as string | null) ?? null,
      expectedDate: day(po.expected_date),
      note: (po.note as string | null) ?? null,
      createdAt: iso(po.created_at),
      lines,
      total: poTotal(lines),
      activity,
    };
  }

  createPurchaseOrder(po: NewPurchaseOrder): Promise<PurchaseOrder> {
    return this.run(async (query) => {
      const supplierId = await this.supplierId(query, po.supplierName);
      const [supplier] = await query(`SELECT lead_time_days FROM suppliers WHERE org_id = $1 AND supplier_id = $2`, [this.organizationId, supplierId]);
      const lines = [];
      for (const line of po.lines) {
        const level = await this.level(query, line.sku);
        if (!level) throw new NotFoundError(`No product with SKU ${line.sku} in your company. list_stock shows the SKUs.`);
        lines.push({ productId: level.productId, quantity: line.quantity, unitCost: line.unitCost ?? level.unitCost });
      }
      // One order number at a time per company: a transaction-scoped lock, so two orders can't take the same number.
      await query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`po:${this.organizationId}`]);
      const [next] = await query(`SELECT COALESCE(MAX(substring(po_number FROM 4)::int), 1000) + 1 AS n FROM purchase_orders WHERE org_id = $1`, [this.organizationId]);
      const poNumber = `PO-${num(next!.n)}`;
      const [created] = await query(
        `INSERT INTO purchase_orders (org_id, po_number, supplier_id, created_by, expected_date, note)
         VALUES ($1, $2, $3, $4, ($5::date + make_interval(days => $6::int))::date, $7) RETURNING po_id`,
        [this.organizationId, poNumber, supplierId, po.userId, po.today, num(supplier!.lead_time_days), po.note ?? null],
      );
      for (const [i, l] of lines.entries()) {
        await query(`INSERT INTO purchase_order_lines (org_id, po_id, line_no, product_id, quantity, unit_cost) VALUES ($1, $2, $3, $4, $5, $6)`, [
          this.organizationId,
          created!.po_id,
          i + 1,
          l.productId,
          l.quantity,
          l.unitCost,
        ]);
      }
      await query(`INSERT INTO po_activity (org_id, po_id, event, actor) VALUES ($1, $2, 'submitted', $3)`, [this.organizationId, created!.po_id, po.userId]);
      return (await this.loadPo(query, poNumber))!;
    });
  }

  listPurchaseOrders(filter: { status?: PoStatus; limit: number }): Promise<PoSummary[]> {
    return this.run(async (query) => {
      const rows = await query(
        `SELECT o.po_number, s.name AS supplier, o.status, o.created_at, o.expected_date,
                COUNT(l.line_no)::int AS lines, COALESCE(SUM(l.quantity * l.unit_cost), 0)::numeric(14,2) AS total
           FROM purchase_orders o
           JOIN suppliers s ON s.org_id = o.org_id AND s.supplier_id = o.supplier_id
           LEFT JOIN purchase_order_lines l ON l.org_id = o.org_id AND l.po_id = o.po_id
          WHERE o.org_id = $1 AND ($2::text IS NULL OR o.status = $2)
          GROUP BY o.po_id, s.name
          ORDER BY o.created_at DESC
          LIMIT $3`,
        [this.organizationId, filter.status ?? null, filter.limit],
      );
      return rows.map((r) => ({ poNumber: String(r.po_number), supplier: String(r.supplier), status: r.status as PoStatus, createdAt: iso(r.created_at), expectedDate: day(r.expected_date), lines: num(r.lines), total: num(r.total) }));
    });
  }

  purchaseOrder(poNumber: string): Promise<PurchaseOrder | null> {
    return this.run((query) => this.loadPo(query, poNumber));
  }

  transition(poNumber: string, from: readonly PoStatus[], to: PoStatus, activity: Omit<PoActivity, "at">, approvedBy?: string): Promise<PurchaseOrder | null> {
    return this.run(async (query) => {
      const [moved] = await query(
        `UPDATE purchase_orders SET status = $3, approved_by = COALESCE($5, approved_by), updated_at = now()
          WHERE org_id = $1 AND po_number = $2 AND status = ANY($4::text[]) RETURNING po_id`,
        [this.organizationId, poNumber.toUpperCase(), to, [...from], approvedBy ?? null],
      );
      if (!moved) return null;
      await query(`INSERT INTO po_activity (org_id, po_id, event, actor, detail) VALUES ($1, $2, $3, $4, $5)`, [this.organizationId, moved.po_id, activity.event, activity.actor, activity.detail]);
      return this.loadPo(query, poNumber);
    });
  }

  receive(poNumber: string, from: readonly PoStatus[], userId: string): Promise<PurchaseOrder | null> {
    return this.run(async (query) => {
      const [moved] = await query(
        `UPDATE purchase_orders SET status = 'received', updated_at = now() WHERE org_id = $1 AND po_number = $2 AND status = ANY($3::text[]) RETURNING po_id, po_number`,
        [this.organizationId, poNumber.toUpperCase(), [...from]],
      );
      if (!moved) return null;
      await query(
        `INSERT INTO stock_movements (org_id, product_id, kind, quantity, reference, created_by)
         SELECT org_id, product_id, 'receipt', quantity, $3, $4 FROM purchase_order_lines WHERE org_id = $1 AND po_id = $2`,
        [this.organizationId, moved.po_id, moved.po_number, userId],
      );
      await query(`INSERT INTO po_activity (org_id, po_id, event, actor) VALUES ($1, $2, 'received', $3)`, [this.organizationId, moved.po_id, userId]);
      return this.loadPo(query, poNumber);
    });
  }

  addActivity(poNumber: string, activity: Omit<PoActivity, "at">): Promise<void> {
    return this.run(async (query) => {
      await query(
        `INSERT INTO po_activity (org_id, po_id, event, actor, detail) SELECT org_id, po_id, $3, $4, $5 FROM purchase_orders WHERE org_id = $1 AND po_number = $2`,
        [this.organizationId, poNumber.toUpperCase(), activity.event, activity.actor, activity.detail],
      );
    });
  }

  dashboard(today: string): Promise<InventoryDashboard> {
    return this.run(async (query) => {
      const [totals] = await query(
        `SELECT COALESCE(SUM(stock_value), 0)::numeric(14,2) AS value, COUNT(*)::int AS products, COUNT(*) FILTER (WHERE low)::int AS low
           FROM stock_levels WHERE org_id = $1 AND active`,
        [this.organizationId],
      );
      const [orders] = await query(
        `SELECT COUNT(*) FILTER (WHERE status = 'submitted')::int AS awaiting,
                COUNT(*) FILTER (WHERE status IN ('approved', 'sent') AND expected_date < $2::date)::int AS overdue
           FROM purchase_orders WHERE org_id = $1`,
        [this.organizationId, today],
      );
      const low = (await query(`SELECT ${LEVEL_COLUMNS} FROM ${LEVEL_FROM} WHERE l.org_id = $1 AND l.active AND l.low ORDER BY l.on_hand - l.reorder_point, l.name LIMIT 10`, [this.organizationId])).map(toLevel);
      const recent = await query(
        `SELECT m.kind, m.quantity, m.reference, m.note, m.created_by, m.created_at, p.sku, p.name
           FROM stock_movements m JOIN products p ON p.org_id = m.org_id AND p.product_id = m.product_id
          WHERE m.org_id = $1 ORDER BY m.created_at DESC, m.movement_id DESC LIMIT 8`,
        [this.organizationId],
      );
      return {
        stockValue: num(totals!.value),
        products: num(totals!.products),
        lowCount: num(totals!.low),
        awaitingApproval: num(orders!.awaiting),
        overdue: num(orders!.overdue),
        low,
        recentMovements: recent.map((r) => ({ ...toMovement(r), sku: String(r.sku), name: String(r.name) })),
      };
    });
  }
}
