import { beforeAll, describe, expect, it } from "vitest";
import { accessToken, mcp, organizationsOf, registerClient, signUp, textOf, tool, type User } from "./lib/client.ts";
import { baseUrl } from "./lib/config.ts";

// A short check of production after each deploy (step 18): the real Worker,
// D1, Secrets Store, Durable Objects, Neon through Hyperdrive and Resend (to
// Resend's test inbox). One tagged test company with an Owner and a Member,
// deleted afterwards by e2e/cleanup.ts whatever happens. It writes nothing to
// Neon (no orders, imports or reports): only reads, and a draft in the
// user's Durable Object. If it fails, the pipeline rolls production back.

const s = {} as { client: string; owner: User; tokenOwner: string; org: string; member: User; tokenMember: string };

beforeAll(async () => {
  s.client = await registerClient();
  s.owner = await signUp("owner");
  [s.org] = (await organizationsOf(s.owner)).map((o) => o.id);
  s.tokenOwner = await accessToken(s.owner, s.client);
});

describe("production", () => {
  it("publishes its sign-in discovery documents", async () => {
    const resource = (await (await fetch(`${baseUrl()}/.well-known/oauth-protected-resource/mcp`)).json()) as any;
    expect(resource.resource).toBe(`${baseUrl()}/mcp`);
    const server = (await (await fetch(`${baseUrl()}/.well-known/oauth-authorization-server/api/auth`)).json()) as any;
    expect(server.code_challenge_methods_supported).toEqual(["S256"]);
    expect(server.client_id_metadata_document_supported).toBe(true);
  });

  it("serves the sign-in pages", async () => {
    for (const path of ["/sign-in", "/consent", "/select-organization", "/accept-invitation"]) {
      expect((await fetch(`${baseUrl()}${path}`)).status, path).toBe(200);
    }
  });

  it("signs up an Owner with their own company and the default roles", async () => {
    const roles = (await tool(s.tokenOwner, "list_roles")).structuredContent.roles.map((r: { name: string }) => r.name);
    expect(roles).toEqual(["Owner", "Admin", "Member"]);
  });

  it("lists the tools and widgets, and reads from Neon through Hyperdrive", async () => {
    const { message } = await mcp(s.tokenOwner, "tools/list");
    expect(message.result.tools.length).toBeGreaterThanOrEqual(30);
    const status = await tool(s.tokenOwner, "database_status");
    expect(status.isError).toBeFalsy();
    expect((await tool(s.tokenOwner, "list_orders")).structuredContent.orders).toEqual([]);
  });

  it("keeps a draft order in the user's Durable Object", async () => {
    await tool(s.tokenOwner, "add_to_draft", { product: "Olive Oil 1L", quantity: 1 });
    expect((await tool(s.tokenOwner, "view_draft")).structuredContent.lines).toHaveLength(1);
  });

  it("invites a Member (a real email, to Resend's test inbox) who then has Member rights only", async () => {
    s.member = await signUp("member");
    const invited = await tool(s.tokenOwner, "invite_member", { email: s.member.email });
    expect(invited.isError).toBeFalsy();
    await s.member.browser.json("/api/auth/organization/accept-invitation", { invitationId: invited.structuredContent.invitationId });
    s.tokenMember = await accessToken(s.member, s.client, s.org);
    expect((await tool(s.tokenMember, "view_draft")).structuredContent.lines).toEqual([]); // their own, not the Owner's
    const refused = await tool(s.tokenMember, "list_company_members");
    expect(refused.isError).toBe(true);
    expect(textOf(refused)).toMatch(/members:read/);
  });
});
