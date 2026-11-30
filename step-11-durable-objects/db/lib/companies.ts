// Copying and removing a company's sales rows from the owner's scripts and
// the database tests, now that row-level security is forced (Neon migration
// 0007). Even the owner sees only the company set for its transaction, so a
// copy from the demo company to another is two steps: read the demo rows into
// a temporary table with 'demo' set, then write them with the target set.
// Temporary tables have no policies and vanish at COMMIT.

interface Queryable {
  query(text: string, params?: unknown[]): Promise<{ rowCount: number | null; rows: Array<Record<string, unknown>> }>;
}

// Parents before children, so every foreign key finds its row. Names come
// from this list, never from input.
export const SALES_TABLES = [
  { name: "categories", columns: "category_id, name" },
  { name: "products", columns: "product_id, name, category_id, list_price" },
  { name: "customers", columns: "customer_id, name, email, city" },
  { name: "orders", columns: "order_id, order_number, customer_id, order_date" },
  { name: "order_items", columns: "order_id, product_id, quantity, unit_price" },
] as const;

/** Sets the company for the rest of the current transaction (as forTenant does in the Worker). */
export async function setTenant(client: Queryable, organizationId: string): Promise<void> {
  await client.query("SELECT set_config('app.tenant_id', $1, true)", [organizationId]);
}

/**
 * Copies the demo company's rows into `organizationId`, inside the caller's
 * transaction. Rows it already has are left alone. Returns rows copied per table.
 */
export async function copyDemoSales(client: Queryable, organizationId: string): Promise<Record<string, number>> {
  await setTenant(client, "demo");
  for (const { name, columns } of SALES_TABLES) {
    await client.query(`CREATE TEMP TABLE copy_${name} ON COMMIT DROP AS SELECT ${columns} FROM ${name}`);
  }
  await setTenant(client, organizationId);
  const copied: Record<string, number> = {};
  for (const { name, columns } of SALES_TABLES) {
    const result = await client.query(
      `INSERT INTO ${name} (org_id, ${columns}) SELECT $1, ${columns} FROM copy_${name} ON CONFLICT DO NOTHING`,
      [organizationId],
    );
    copied[name] = result.rowCount ?? 0;
  }
  return copied;
}

/** Deletes every sales row of `organizationId` (children first), inside the caller's transaction. */
export async function deleteCompanySales(client: Queryable, organizationId: string): Promise<void> {
  await setTenant(client, organizationId);
  for (const name of ["order_items", "orders", "customers", "products", "categories"]) {
    await client.query(`DELETE FROM ${name} WHERE org_id = $1`, [organizationId]);
  }
}
