import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Client } from "@neondatabase/serverless";
import { connectToBranch } from "../db/lib/neon-branch.ts";
import { setTenant } from "../db/lib/companies.ts";
import { SqlPlaybookRepository } from "../src/infrastructure/persistence/neon/sql-playbook-repository";
import { appDatabase, TEST_BRANCH } from "./app-database";

// company_playbook (Neon migration 0012) on a real branch, as stockroom_app
// under row-level security: each company reads and writes only its own row,
// and every save bumps the version the skill's frontmatter carries.

const run = `playbook-${Date.now().toString(36)}`;
const A = `${run}-a`;
const B = `${run}-b`;
let client: Client;

beforeAll(async () => {
  client = await connectToBranch(TEST_BRANCH);
});

afterAll(async () => {
  if (!client) return;
  for (const org of [A, B]) {
    await client.query("BEGIN");
    await setTenant(client, org);
    await client.query("DELETE FROM company_playbook WHERE org_id = $1", [org]);
    await client.query("COMMIT");
  }
  await client.end();
});

describe("company_playbook", () => {
  it("keeps each company's playbook to itself, and versions every save", async () => {
    const a = new SqlPlaybookRepository(appDatabase(client), A);
    const b = new SqlPlaybookRepository(appDatabase(client), B);
    expect(await a.get()).toBeNull();
    const first = await a.save({ salesTargets: "A: 4,000", productTerms: "", signOffSteps: "" }, "u-a");
    const second = await a.save({ salesTargets: "A: 5,000", productTerms: "cases of 4", signOffSteps: "" }, "u-a");
    expect(first.version).toBe(1);
    expect(second.version).toBe(2);
    expect(await b.get()).toBeNull();
    const rows = await appDatabase(client).forTenant(B, (q) => q("SELECT count(*)::int AS n FROM company_playbook", []));
    expect(rows[0].n).toBe(0); // no WHERE clause, and still nothing of A's
  }, 60_000);

  it("refuses text over 600 characters at the database too", async () => {
    await expect(new SqlPlaybookRepository(appDatabase(client), A).save({ salesTargets: "x".repeat(601), productTerms: "", signOffSteps: "" }, "u-a")).rejects.toThrow(
      /check constraint/,
    );
  }, 60_000);
});
