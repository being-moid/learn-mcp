// Closing a company (book lesson 18.14): its business rows are deleted from
// every tenant database it could be in, children first, inside one
// transaction per database. Counts only, by default; --apply to delete.
//
//   npm run db:close-company -- --branch step-08 --org <organization ID>
//   npm run db:close-company -- --branch step-08 --org <organization ID> --apply
//
// The auth side (the organization, its members, roles and invitations in D1)
// is removed through Better Auth's organization delete, which records it in
// the outbox; the read models follow. Remove its organization_database row
// and its KV entries (prefix org:<id>:) at the same time.
//
// Plain TypeScript run directly by Node (type stripping).

import { deleteCompanySales, SALES_TABLES, setTenant } from "./lib/companies.ts";
import { connectToBranch, fail, parseArgs } from "./lib/neon-branch.ts";
import { TENANT_DATABASES } from "./lib/tenant-databases.ts";

const { flags } = parseArgs(process.argv.slice(2));
const org = flags.get("org");
const apply = flags.has("apply");
if (!org || !/^[A-Za-z0-9_-]{1,64}$/.test(org)) fail("Say which company to close: --org <organization ID>.");
if (org === "demo") fail("The demo company holds the sample data every company is seeded from; it isn't closed.");

for (const { database } of TENANT_DATABASES) {
  const client = await connectToBranch(flags.get("branch"), database);
  try {
    await client.query("BEGIN");
    await setTenant(client, org);
    const counts: string[] = [];
    for (const { name } of [...SALES_TABLES, { name: "company_settings" }]) {
      const [{ n }] = (await client.query(`SELECT count(*)::int AS n FROM ${name} WHERE org_id = $1`, [org])).rows;
      if (n) counts.push(`${name} ${n}`);
    }
    if (apply && counts.length) {
      await deleteCompanySales(client, org);
      await client.query("DELETE FROM company_settings WHERE org_id = $1", [org]);
    }
    await client.query(apply ? "COMMIT" : "ROLLBACK");
    console.log(`${database}: ${counts.length ? counts.join(", ") : "nothing"}${apply && counts.length ? " (deleted)" : ""}`);
  } catch (err) {
    await client.query("ROLLBACK");
    fail(`${database}: nothing deleted: ${err instanceof Error ? err.message : String(err)}`);
  } finally {
    await client.end();
  }
}
if (!apply) console.log("Nothing deleted. Run with --apply to close the company's data.");
