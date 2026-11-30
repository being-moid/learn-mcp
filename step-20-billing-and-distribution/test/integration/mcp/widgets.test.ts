import { describe, expect, it } from "vitest";
import { callConfirmed, callTool, rpc } from "../helpers/mcp";
import { addMember, createAccount, issueAccessToken, registerClient } from "../helpers/oauth";

// The MCP Apps widgets (step 09): each linked tool names its ui:// resource
// in _meta.ui.resourceUri, the resources are served with the MCP Apps MIME
// type, the pages hold code but no company's data, and a widget's call back
// to the server (app.callServerTool arrives as an ordinary tools/call) is
// checked like any other.

const LINKS: Record<string, string> = {
  list_orders: "ui://stockroom/orders-table.html",
  get_sales_summary: "ui://stockroom/sales-chart.html",
  open_order_form: "ui://stockroom/order-form.html",
  // Step 19: the dashboard and the widget library's other views.
  show_sales_dashboard: "ui://stockroom/sales-dashboard.html",
  get_sales_kpis: "ui://stockroom/kpi-cards.html",
  get_report_status: "ui://stockroom/report.html",
  view_draft: "ui://stockroom/records-table.html",
  get_import_status: "ui://stockroom/records-table.html",
  answer_business_question: "ui://stockroom/records-table.html",
  list_recent_events: "ui://stockroom/records-table.html",
  // Step 20.
  get_my_plan: "ui://stockroom/plan-usage.html",
};

describe("MCP Apps widgets", () => {
  it("each linked tool names its widget with the standard _meta.ui.resourceUri", async () => {
    const { tools } = (await rpc("tools/list", {})).result;
    for (const [name, uri] of Object.entries(LINKS)) {
      const tool = tools.find((t: { name: string }) => t.name === name);
      expect(tool._meta?.ui?.resourceUri, name).toBe(uri);
    }
    // Tools without a widget don't claim one.
    expect(tools.find((t: { name: string }) => t.name === "create_order")._meta?.ui).toBeUndefined();
  });

  it("serves the widgets as ui:// resources with the MCP Apps MIME type", async () => {
    const { resources } = (await rpc("resources/list", {})).result;
    for (const uri of Object.values(LINKS)) {
      expect(resources.find((r: { uri: string }) => r.uri === uri)?.mimeType, uri).toBe("text/html;profile=mcp-app");
    }
  });

  it("each page is self-contained, says which widget it is, and holds no data", async () => {
    for (const [name, uri] of Object.entries(LINKS)) {
      const { contents } = (await rpc("resources/read", { uri }, uri)).result;
      const html: string = contents[0].text;
      expect(contents[0].mimeType).toBe("text/html;profile=mcp-app");
      expect(html, name).toContain(`data-widget="${uri.split("/").pop()!.replace(".html", "")}"`);
      expect(html).not.toMatch(/<script[^>]+src=|<link[^>]+href=/); // nothing fetched from elsewhere
      expect(html).not.toContain("Corner Market"); // data comes with the tool result, not the page
    }
  });

  it("open_order_form returns the company's customers and products for the form", async () => {
    const result = await callTool("open_order_form", {});
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent.customers).toContain("Corner Market");
    expect(result.structuredContent.products[0]).toHaveProperty("listPrice");
    expect(result.content[0].text).toContain("Order form opened");
  });

  it("the form and its submit need sales:write: a read-only member is refused both", async () => {
    const owner = await createAccount("Widget Owner");
    const client = await registerClient();
    const ownerToken = await issueAccessToken(owner, client);
    const member = await addMember(owner, "Widget Viewer");
    const memberToken = await issueAccessToken(member, client, owner.organizationId);
    const viewer = await callTool("create_role", { name: "Viewer", permissions: ["sales:read"] }, ownerToken);
    await callConfirmed("assign_member_role", { email: member.email, roleId: viewer.structuredContent.id }, ownerToken);

    expect((await callTool("open_order_form", {}, memberToken)).content[0].text).toContain('"sales:write" permission');
    // What the form's submit sends (app.callServerTool) is an ordinary tools/call.
    const submit = await callTool("create_order", { customer: "Corner Market", lines: [{ product: "Olive Oil 1L", quantity: 1 }] }, memberToken);
    expect(submit.content[0].text).toContain('"sales:write" permission');
    // The table still works for them.
    expect((await callTool("list_orders", {}, memberToken)).isError).toBeFalsy();
  });
});
