import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Client } from "@neondatabase/serverless";
import { POLICY_SETS } from "../db/content/policies.ts";
import { connectToBranch } from "../db/lib/neon-branch.ts";
import { setTenant } from "../db/lib/companies.ts";
import { PolicyService } from "../src/application/services/policy-service";
import { TestEmbedder } from "../src/infrastructure/ai/test-embedder";
import { SqlPolicyRepository } from "../src/infrastructure/persistence/neon/sql-policy-repository";
import { appDatabase, TEST_BRANCH } from "./app-database";
import { membership } from "../test/fakes/memberships";

// Search by meaning on real pgvector, as stockroom_app under row-level
// security, with the deterministic test embedder (no network). Company A has
// the standard policies (15% discount limit), company B the strict ones
// (10%), in the same shared database; B also gets a document A doesn't have.
// A's searches must only ever return A's passages.

const run = `policy-${Date.now().toString(36)}`;
const A = `${run}-a`;
const B = `${run}-b`;
let client: Client;
const service = (org: string, role: "owner" | "member" = "owner") =>
  new PolicyService(new SqlPolicyRepository(appDatabase(client), org), new TestEmbedder(), membership(`u-${org}`, org, role));

beforeAll(async () => {
  client = await connectToBranch(TEST_BRANCH);
  for (const d of POLICY_SETS.standard) await service(A).addDocument(d.documentId, d.title, d.text);
  for (const d of POLICY_SETS.strict) await service(B).addDocument(d.documentId, d.title, d.text);
  await service(B).addDocument("delivery", "Delivery terms", "1. Free delivery on orders over 300 US dollars within the metro area.");
});

afterAll(async () => {
  if (!client) return;
  for (const org of [A, B]) {
    await client.query("BEGIN");
    await setTenant(client, org);
    await client.query("DELETE FROM policy_documents WHERE org_id = $1", [org]);
    await client.query("COMMIT");
  }
  await client.end();
});

describe("search_sales_policy on pgvector", () => {
  it("cites the company's own rule: the same question gets each company's own limit", async () => {
    const question = "How much discount can sales staff give without asking anyone?";
    const a = await service(A).searchPolicies(question);
    const b = await service(B).searchPolicies(question);
    expect(a.abstained).toBe(false);
    expect(b.abstained).toBe(false);
    expect(a.passages[0]).toMatchObject({ document: "discounts", line: 1 });
    expect(a.passages[0].content).toContain("15%");
    expect(b.passages[0].content).toContain("10%");
  }, 60_000);

  it("never returns another company's passage", async () => {
    for (const q of ["free delivery metro area", "finance director approval", "restocking fee", "credit limit 2,000"]) {
      const result = await service(A).searchPolicies(q);
      const text = JSON.stringify(result);
      expect(text, q).not.toContain("metro area");
      expect(text, q).not.toContain("finance director");
      expect(text, q).not.toContain("restocking");
      expect(text, q).not.toContain("2,000");
    }
  }, 120_000);

  it("abstains when nothing is close enough", async () => {
    const result = await service(A).searchPolicies("What colour are the delivery vans painted?");
    expect(result.abstained).toBe(true);
    expect(result.passages).toEqual([]);
  }, 60_000);

  it("replacing a document removes its old rules in one go, and bumps the version", async () => {
    const before = await service(B).addDocument("delivery", "Delivery terms", "1. Delivery is free on orders over 500 US dollars.\n2. Rural delivery costs 25 US dollars.");
    expect(before.passages).toBe(2);
    const rows = (await appDatabase(client).forTenant(B, (q) => q("SELECT line, content FROM policy_passages WHERE org_id = $1 AND document_id = 'delivery' ORDER BY line", [B])));
    expect(rows.map((r) => r.content)).toEqual(["Delivery is free on orders over 500 US dollars.", "Rural delivery costs 25 US dollars."]);
    expect(before.version).toBe(2);
  }, 60_000);

  it("refuses a member, and a document with no numbered rules", async () => {
    await expect(service(A, "member").addDocument("x", "X", "1. A rule.")).rejects.toThrow(/policies:manage/);
    await expect(service(A).addDocument("x", "X", "Just prose, no rules.")).rejects.toThrow(/no numbered rules/);
  }, 60_000);

  it("refuses an embedding of the wrong length at the database", async () => {
    await expect(
      appDatabase(client).forTenant(A, (q) =>
        q("INSERT INTO policy_passages (org_id, document_id, line, content, embedding) VALUES ($1, 'discounts', 99, 'x', $2::vector)", [A, "[1,2,3]"]),
      ),
    ).rejects.toThrow(/expected 1024 dimensions/);
  }, 60_000);
});
