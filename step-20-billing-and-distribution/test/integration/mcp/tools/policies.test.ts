import { describe, expect, it } from "vitest";
import { callConfirmed, callTool, rpc } from "../../helpers/mcp";
import { addMember, createAccount, issueAccessToken, registerClient } from "../../helpers/oauth";

// The search tools' contracts in the Workers runtime, with the test embedder
// and the in-memory search (DATABASE_FOR_TESTS, EMBEDDER_FOR_TESTS). The
// real SQL and pgvector are tested by test-db/policy-search.db.ts, and the
// real model by `npm run eval:retrieval`.

const DISCOUNTS = "Discount policy\n1. Sales staff may give up to 15% off the list price without asking anyone.\n2. Discounts above 15% need a sales manager's written approval.";

async function companyWithPolicy() {
  const owner = await createAccount("Policy Owner");
  const client = await registerClient();
  const ownerToken = await issueAccessToken(owner, client);
  const member = await addMember(owner, "Policy Member");
  const memberToken = await issueAccessToken(member, client, owner.organizationId);
  const added = await callConfirmed("add_policy_document", { document_id: "discounts", title: "Discount policy", text: DISCOUNTS }, ownerToken);
  return { ownerToken, memberToken, added };
}

describe("search tools", () => {
  it("are listed with the right hints", async () => {
    const { tools } = (await rpc("tools/list", {})).result;
    const by = (n: string) => tools.find((t: { name: string }) => t.name === n);
    expect(by("search_sales_policy").annotations).toMatchObject({ readOnlyHint: true });
    expect(by("find_products").annotations).toMatchObject({ readOnlyHint: true });
    expect(by("add_policy_document").annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true });
  });

  it("add_policy_document stores one passage per rule, and search cites document and line", async () => {
    const { added, memberToken } = await companyWithPolicy();
    expect(added.structuredContent).toEqual({ documentId: "discounts", version: 1, passages: 2 });
    const found = await callTool("search_sales_policy", { question: "how much discount off the list price without asking?" }, memberToken);
    expect(found.structuredContent.abstained).toBe(false);
    expect(found.structuredContent.passages[0]).toMatchObject({ document: "discounts", line: 1 });
    expect(found.content[0].text).toContain("(discounts, line 1)");
  });

  it("abstains, and says so, when the policies don't cover the question", async () => {
    const { memberToken } = await companyWithPolicy();
    const result = await callTool("search_sales_policy", { question: "what colour are the delivery vans?" }, memberToken);
    expect(result.structuredContent).toMatchObject({ abstained: true, passages: [] });
    expect(result.content[0].text).toContain("don't cover this");
  });

  it("one company's search never returns another company's passage", async () => {
    await companyWithPolicy(); // company A has a discount policy
    const other = await createAccount("No Policy");
    const otherToken = await issueAccessToken(other, await registerClient());
    const result = await callTool("search_sales_policy", { question: "how much discount off the list price without asking?" }, otherToken);
    expect(result.structuredContent.abstained).toBe(true);
    expect(JSON.stringify(result)).not.toContain("15%");
  });

  it("refuses members, documents without numbered rules, and documents that are too large", async () => {
    const { memberToken, ownerToken } = await companyWithPolicy();
    const member = await callConfirmed("add_policy_document", { document_id: "returns", title: "Returns", text: "1. A rule." }, memberToken);
    expect(member.content[0].text).toContain('"policies:manage" permission');
    const prose = await callConfirmed("add_policy_document", { document_id: "returns", title: "Returns", text: "No rules here." }, ownerToken);
    expect(prose.content[0].text).toContain("no numbered rules");
    const huge = Array.from({ length: 60 }, (_, i) => `${i + 1}. Rule number ${i + 1}.`).join("\n");
    expect((await callConfirmed("add_policy_document", { document_id: "huge", title: "Huge", text: huge }, ownerToken)).content[0].text).toContain("the limit is 50");
    expect((await callConfirmed("add_policy_document", { document_id: "Bad Name", title: "X", text: "1. A." }, ownerToken)).isError).toBe(true);
  });

  it("find_products says so when nothing matches", async () => {
    const result = await callTool("find_products", { query: "something to keep vaccines cold" });
    expect(result.structuredContent.products).toEqual([]);
    expect(result.content[0].text).toContain("No product in the catalogue matches");
  });
});
