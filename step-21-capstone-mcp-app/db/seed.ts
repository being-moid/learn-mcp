// Seeds one company's sample inventory: two suppliers, four products and
// their opening stock (the same sample the tests use), so a new company has
// something to look at in a demo.
//
//   node db/seed.ts --branch main --org <organizationId>
//
// The organization ID comes from D1 (a company that already exists): the
// script refuses an ID with characters an ID never has. It runs as the owner
// with the company set for row-level security, exactly like the Worker's
// transactions, and does nothing if the company already has products.
//
// Plain TypeScript run directly by Node (type stripping).

import { connectToBranch, fail, parseArgs } from "./lib/neon-branch.ts";

const SUPPLIERS = [
  { name: "Andalus Foods", email: "orders@andalus.example", lead: 5, terms: "Net 30. Free delivery over $500." },
  { name: "Valley Grains", email: "sales@valleygrains.example", lead: 10, terms: "Net 15." },
];
const PRODUCTS = [
  { sku: "OIL-1L", name: "Olive Oil 1L", unit: "bottle", cost: 6.5, point: 20, qty: 48, supplier: "Andalus Foods", onHand: 12 },
  { sku: "RICE-5KG", name: "Basmati Rice 5kg", unit: "bag", cost: 9.8, point: 10, qty: 20, supplier: "Valley Grains", onHand: 35 },
  { sku: "FLOUR-2KG", name: "Bread Flour 2kg", unit: "bag", cost: 2.4, point: 15, qty: 30, supplier: "Valley Grains", onHand: 8 },
  { sku: "TOM-400", name: "Chopped Tomatoes 400g", unit: "tin", cost: 0.7, point: 40, qty: 96, supplier: "Andalus Foods", onHand: 120 },
];

const { flags } = parseArgs(process.argv.slice(2));
const org = flags.get("org") ?? "";
if (!/^[A-Za-z0-9_-]{6,64}$/.test(org)) fail("Usage: node db/seed.ts --branch <branch> --org <organizationId>");

const client = await connectToBranch(flags.get("branch"));
try {
  await client.query("BEGIN");
  await client.query("SELECT set_config('app.tenant_id', $1, true)", [org]);
  await client.query("SET LOCAL ROLE stockroom_app");
  const { rows } = await client.query("SELECT count(*)::int AS n FROM products WHERE org_id = $1", [org]);
  if (rows[0].n > 0) {
    console.log(`Company ${org} already has ${rows[0].n} product(s): nothing seeded.`);
    await client.query("ROLLBACK");
  } else {
    for (const s of SUPPLIERS) await client.query("INSERT INTO suppliers (org_id, name, email, lead_time_days, terms_note) VALUES ($1, $2, $3, $4, $5)", [org, s.name, s.email, s.lead, s.terms]);
    for (const p of PRODUCTS) {
      const { rows: [created] } = await client.query(
        `INSERT INTO products (org_id, sku, name, unit, unit_cost, reorder_point, reorder_quantity, preferred_supplier_id)
         SELECT $1, $2, $3, $4, $5, $6, $7, supplier_id FROM suppliers WHERE org_id = $1 AND name = $8 RETURNING product_id`,
        [org, p.sku, p.name, p.unit, p.cost, p.point, p.qty, p.supplier],
      );
      await client.query("INSERT INTO stock_movements (org_id, product_id, kind, quantity, reference, created_by) VALUES ($1, $2, 'count', $3, 'opening stock', 'seed')", [org, created.product_id, p.onHand]);
    }
    await client.query("COMMIT");
    console.log(`Seeded company ${org}: ${SUPPLIERS.length} suppliers, ${PRODUCTS.length} products with opening stock.`);
  }
} catch (err) {
  await client.query("ROLLBACK").catch(() => {});
  fail(`Stopped: ${err instanceof Error ? err.message.split("\n")[0] : String(err)}`);
} finally {
  await client.end();
}
