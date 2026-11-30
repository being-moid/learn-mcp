import { beforeAll, describe, expect, it } from "vitest";
import { accessToken, mcp, registerClient, signUp, tool, type User } from "./lib/client.ts";
import { baseUrl } from "./lib/config.ts";

// A short check of production after each deploy: discovery, sign-up, the
// OAuth flow, the tools list, and a read from Neon (main branch) through
// stockroom_app. It writes nothing to Neon; its tagged D1 rows are deleted by
// e2e/cleanup.ts whatever happens. If it fails, the pipeline rolls back.

const s = {} as { owner: User; token: string };

beforeAll(async () => {
  s.owner = await signUp("owner");
  s.token = await accessToken(s.owner, await registerClient());
});

describe("Stockroom Inventory in production", () => {
  it("publishes its sign-in metadata and policies", async () => {
    const resource = (await (await fetch(`${baseUrl()}/.well-known/oauth-protected-resource/mcp`)).json()) as { resource: string };
    expect(resource.resource).toBe(`${baseUrl()}/mcp`);
    for (const path of ["/privacy", "/terms", "/sign-in"]) expect((await fetch(`${baseUrl()}${path}`)).status, path).toBe(200);
  });

  it("signs up an Owner with the default roles and reads from Neon", async () => {
    expect((await tool(s.token, "list_roles")).structuredContent.roles.map((r: { name: string }) => r.name)).toEqual(["Owner", "Manager", "Staff"]);
    expect((await mcp(s.token, "tools/list")).message.result.tools.length).toBeGreaterThanOrEqual(25);
    const stock = await tool(s.token, "list_stock", {});
    expect(stock.isError).toBeFalsy();
    expect(stock.structuredContent.products).toEqual([]);
    expect((await tool(s.token, "inventory_dashboard", {})).structuredContent.products).toBe(0);
  });
});
