import type { McpServer } from "@modelcontextprotocol/server";
import { registerAppResource, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import { WIDGET_CSS, WIDGET_JS, type WIDGET_NAMES } from "./generated";

// The MCP Apps screens (step 09's pattern; Stockroom Inventory's screens in step 21), served as ui:// resources with the MCP
// Apps MIME type (text/html;profile=mcp-app), which tells the host to render
// them in a sandboxed iframe rather than show the source. A tool links to one
// with _meta.ui.resourceUri (tool-kit.ts); the host fetches the resource,
// renders it, and hands it the tool's result.
//
// The pages hold no data: just the code. Data arrives as the tool's result,
// for the signed-in user's company only, so the same page is safe to cache
// and serve to everyone.

export type WidgetName = (typeof WIDGET_NAMES)[number];

export const WIDGETS: Record<WidgetName, { uri: string; title: string; description: string }> = {
  "stock-table": {
    uri: "ui://stockroom/stock-table.html",
    title: "Stock table",
    description: "Products from list_stock with on-hand quantity, reorder point, supplier and a Low flag, and a button to open the reorder form for low items.",
  },
  "reorder-form": {
    uri: "ui://stockroom/reorder-form.html",
    title: "Reorder form",
    description: "From open_reorder_form: a supplier's low products with suggested quantities to edit; submitting creates a purchase order for approval (create_purchase_order).",
  },
  "po-card": {
    uri: "ui://stockroom/po-card.html",
    title: "Purchase-order card",
    description: "One purchase order: supplier, lines, total, status, its history and the caller's next actions (approve, delivery received).",
  },
  "inventory-dashboard": {
    uri: "ui://stockroom/inventory-dashboard.html",
    title: "Inventory dashboard",
    description: "From inventory_dashboard: KPI cards (stock value, low items, orders awaiting approval, overdue deliveries), the low-stock list and recent movements.",
  },
  "records-table": {
    uri: "ui://stockroom/records-table.html",
    title: "Purchase-order draft",
    description: "The user's purchase-order draft (view_po_draft, add_to_po_draft, set_po_draft_quantity) as a table.",
  },
};

/** One widget's page: the shared bundle, told which widget to show. */
export function widgetHtml(name: WidgetName): string {
  return (
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="light dark">` +
    `<title>${WIDGETS[name].title}</title><style>${WIDGET_CSS}</style></head>` +
    `<body><div id="root" data-widget="${name}"></div><script>${WIDGET_JS}</script></body></html>`
  );
}

export function registerWidgets(server: McpServer): void {
  for (const [name, widget] of Object.entries(WIDGETS) as Array<[WidgetName, (typeof WIDGETS)[WidgetName]]>) {
    registerAppResource(server, widget.title, widget.uri, { description: widget.description }, async () => ({
      contents: [{ uri: widget.uri, mimeType: RESOURCE_MIME_TYPE, text: widgetHtml(name) }],
    }));
  }
}
