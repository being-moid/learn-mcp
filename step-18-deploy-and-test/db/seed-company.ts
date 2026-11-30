// Copies the demo company's sample sales (org_id 'demo', loaded by migration
// 0004) into a real company, so a signed-in user of that company sees data.
//
//   npm run db:seed -- --branch step-08-dev --org <organization ID>
//   npm run db:seed -- --branch step-08 --org <ID> --database stockroom_enterprise   (a dedicated company)
//
// The organization ID is the company's ID in the auth database (D1), the
// one in the access token. Find yours with:
//   npx wrangler d1 execute AUTH_DB --remote --command 'SELECT "id", "name" FROM "organization"'
//
// It's safe to run twice: rows the company already has are left alone (ON
// CONFLICT DO NOTHING), and everything runs in one transaction, so a failure
// copies nothing. Row-level security is forced, so the copy goes through
// db/lib/companies.ts, which sets the company for each side. IDs are copied
// as they are: they only need to be unique within a company, because the company is part of every key.
//
// Plain TypeScript run directly by Node (type stripping).

import { copyDemoSales } from "./lib/companies.ts";
import { connectToBranch, fail, parseArgs } from "./lib/neon-branch.ts";

const { flags } = parseArgs(process.argv.slice(2));
const org = flags.get("org");
if (!org) fail("Say which company to copy the sample data into: --org <organization ID>.");
if (org === "demo") fail("That's the demo company itself; give your own organization's ID.");
if (!/^[A-Za-z0-9_-]{1,64}$/.test(org)) fail("That doesn't look like an organization ID (letters, digits, - and _ only).");

// A dedicated-tier company is seeded in its own database: --database stockroom_enterprise.
const client = await connectToBranch(flags.get("branch"), flags.get("database") || "neondb");
try {
  await client.query("BEGIN");
  const copied = await copyDemoSales(client, org);
  for (const [table, n] of Object.entries(copied)) console.log(`${table}: ${n} row(s) copied`);
  await client.query("COMMIT");
  console.log(`Done: company ${org} has the sample sales.`);
} catch (err) {
  await client.query("ROLLBACK");
  fail(`Nothing was copied: ${err instanceof Error ? err.message : String(err)}`);
} finally {
  await client.end();
}
