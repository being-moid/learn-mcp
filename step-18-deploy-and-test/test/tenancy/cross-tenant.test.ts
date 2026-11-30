import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { callConfirmed, callTool, rpc } from "../integration/helpers/mcp";
import { addMember, addOrganization, browserPost, createAccount, issueAccessToken, registerClient, type TestAccount } from "../integration/helpers/oauth";

// The cross-tenant suite (step 07, book lessons 18.13 and 19.12). Two
// companies: A on the shared tier and B on the dedicated tier. Every test
// acts as A (or as someone who used to be in A) and tries to reach B, or to
// keep a right it lost. It passes only if every attempt fails.
//
// This half runs in the Workers runtime against real auth (D1, OAuth tokens,
// the access check and the tenant context) with the business database
// replaced by stand-ins. The other half runs the real SQL against both Neon
// databases (shared and dedicated) with row-level security:
// test-db/tenancy.db.ts and test-db/data-matrix.db.ts (`npm run test:db`).

interface Company {
  owner: TestAccount;
  ownerToken: string;
  member: TestAccount;
  memberToken: string;
}

async function company(name: string, tier: "shared" | "dedicated"): Promise<Company> {
  const owner = await createAccount(`${name} Owner`);
  const client = await registerClient();
  const member = await addMember(owner, `${name} Member`);
  if (tier === "dedicated") {
    await env.AUTH_DB.prepare(`INSERT INTO "organization_database" ("organizationId", "tier", "database") VALUES (?, 'dedicated', 'HYPERDRIVE_ENTERPRISE')`)
      .bind(owner.organizationId)
      .run();
  }
  return {
    owner,
    ownerToken: await issueAccessToken(owner, client),
    member,
    memberToken: await issueAccessToken(member, client, owner.organizationId),
  };
}

const text = (result: { content: Array<{ text: string }> }) => result.content.map((c) => c.text).join("\n");

describe("cross-tenant: company A (shared) against company B (dedicated)", async () => {
  const a = await company("Alpha", "shared");
  const b = await company("Bravo", "dedicated");

  it("no tool takes a company, tenant or user ID as input", async () => {
    const { tools } = (await rpc("tools/list", {}, undefined, a.ownerToken)).result;
    expect(tools.length).toBeGreaterThan(15);
    for (const tool of tools) {
      const inputs = Object.keys(tool.inputSchema.properties ?? {});
      expect(inputs.filter((k) => /org|company|tenant|user_?id|member_?id/i.test(k)), tool.name).toEqual([]);
    }
  });

  it("each company is routed to its own tier, from the server's records, not the request", async () => {
    const alpha = await callTool("database_status", {}, a.ownerToken);
    const bravo = await callTool("database_status", {}, b.ownerToken);
    expect(alpha.structuredContent.tier).toBe("shared");
    expect(bravo.structuredContent.tier).toBe("dedicated");
  });

  it("an argument naming another company is ignored: the token decides", async () => {
    const answer = await callTool(
      "answer_business_question",
      { question: "top_products", orgId: b.owner.organizationId, organization_id: b.owner.organizationId, company: "Bravo" },
      a.ownerToken,
    );
    if (!answer.isError) expect(answer.structuredContent.rows[0].organization).toBe(a.owner.organizationId);
    expect(JSON.stringify(answer)).not.toContain(b.owner.organizationId);
  });

  it("settings are per company: A's change never reaches B, in the database or the cache", async () => {
    const before = await callTool("get_company_settings", {}, b.ownerToken); // fills B's cache entry
    expect(before.structuredContent.currency).toBe("USD");
    const changed = await callTool("update_company_settings", { currency: "eur", sales_threshold: 250 }, a.ownerToken);
    expect(changed.structuredContent).toMatchObject({ currency: "EUR", salesThreshold: 250 });

    expect((await callTool("get_company_settings", {}, a.memberToken)).structuredContent.currency).toBe("EUR");
    expect((await callTool("get_company_settings", {}, b.ownerToken)).structuredContent.currency).toBe("USD");
    // The cache keys are the tenant's own, and only these two exist for them.
    const keys = (await env.TENANT_CACHE.list({ prefix: "org:" })).keys.map((k) => k.name);
    expect(keys).toContain(`org:${a.owner.organizationId}:settings`);
    expect(keys).toContain(`org:${b.owner.organizationId}:settings`);
    expect(keys.every((k) => k.startsWith("org:") && k.split(":").length === 3)).toBe(true);
  });

  it("a member can read settings but not change them (403-style refusal)", async () => {
    const refused = await callTool("update_company_settings", { currency: "GBP" }, a.memberToken);
    expect(refused.isError).toBe(true);
    expect(text(refused)).toContain('"settings:manage" permission');
    expect((await callTool("get_company_settings", {}, a.ownerToken)).structuredContent.currency).not.toBe("GBP");
  });

  it("A's admin can't touch B's members: B's member is 'not a member' to A", async () => {
    const remove = await callConfirmed("remove_member", { email: b.member.email }, a.ownerToken);
    expect(remove.isError).toBe(true);
    expect(text(remove)).toContain("is a member of your organization");
    const assign = await callConfirmed("assign_member_role", { email: b.member.email, roleId: "anything" }, a.ownerToken);
    expect(assign.isError).toBe(true);
    // B's member still works.
    expect((await callTool("list_orders", {}, b.memberToken)).isError).toBeFalsy();
  });

  it("A can't switch to B: making B active is refused, and no token for B is issued", async () => {
    const setActive = await browserPost(a.owner, "/api/auth/organization/set-active", { organizationId: b.owner.organizationId });
    expect(setActive.ok).toBe(false);
    // With a second company of their own, A is sent to the picker; picking B fails.
    await addOrganization(a.owner, "Alpha Two");
    await expect(issueAccessToken(a.owner, await registerClient(), b.owner.organizationId)).rejects.toThrow();
  });

  it("list_my_companies shows only the caller's own companies, and says to reconnect to switch", async () => {
    const listed = await callTool("list_my_companies", {}, a.ownerToken);
    const names = listed.structuredContent.companies.map((c: { name: string }) => c.name);
    expect(names.some((n: string) => n.includes("Bravo"))).toBe(false);
    expect(listed.structuredContent.companies.find((c: { current: boolean }) => c.current)).toBeDefined();
    expect(text(listed)).toContain("reconnect");
  });

  it("a demoted admin loses admin tools on the next call, with the same token", async () => {
    const roles = (await callTool("list_roles", {}, a.ownerToken)).structuredContent.roles;
    const adminRole = roles.find((r: { builtin: string }) => r.builtin === "admin");
    const memberRole = roles.find((r: { builtin: string }) => r.builtin === "member");
    await callConfirmed("assign_member_role", { email: a.member.email, roleId: adminRole.id }, a.ownerToken);
    expect((await callTool("update_company_settings", { fiscal_year_start: 7 }, a.memberToken)).isError).toBeFalsy();

    await callConfirmed("assign_member_role", { email: a.member.email, roleId: memberRole.id }, a.ownerToken);
    const refused = await callTool("update_company_settings", { fiscal_year_start: 4 }, a.memberToken);
    expect(refused.isError).toBe(true);
    expect(text(refused)).toContain('"settings:manage" permission');
  });

  it("a removed member is refused on their next call, before any tool runs", async () => {
    expect((await callTool("list_orders", {}, b.memberToken)).isError).toBeFalsy();
    await callConfirmed("remove_member", { email: b.member.email }, b.ownerToken);
    // The access check answers before the MCP handler: HTTP 403, not_a_member.
    const after = await rpc("tools/call", { name: "list_orders", arguments: {} }, undefined, b.memberToken).then(
      () => "allowed",
      (e: Error) => e.message,
    );
    expect(after).toMatch(/^HTTP 403: .*not_a_member/);
  });
});
