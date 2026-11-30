import type { McpServer } from "@modelcontextprotocol/server";
import { registerAppResource, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import { WIDGET_CSS, WIDGET_JS, type WIDGET_NAMES } from "./generated";

// The MCP Apps widgets (step 09), served as ui:// resources with the MCP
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
  "orders-table": {
    uri: "ui://stockroom/orders-table.html",
    title: "Orders table",
    description: "A table of orders from list_orders, with a button to load the next page.",
  },
  "sales-chart": {
    uri: "ui://stockroom/sales-chart.html",
    title: "Sales chart",
    description: "A bar chart of revenue from get_sales_summary, with the period's total.",
  },
  "order-form": {
    uri: "ui://stockroom/order-form.html",
    title: "Order form",
    description: "An order-entry form that records the order with create_order.",
  },
  "task-status": {
    uri: "ui://stockroom/task-status.html",
    title: "Report progress",
    description: "Follows a sales report from generate_sales_report: its current step, then the finished report.",
  },
  // The step 19 widgets, built from the widget library (widgets/lib.tsx).
  "kpi-cards": {
    uri: "ui://stockroom/kpi-cards.html",
    title: "KPI cards",
    description: "Headline numbers for one month from get_sales_kpis (revenue, orders, average order, year to date), each with its change against the month before.",
  },
  "sales-dashboard": {
    uri: "ui://stockroom/sales-dashboard.html",
    title: "Sales dashboard",
    description: "The whole picture from show_sales_dashboard: KPI cards, revenue by month, the latest orders, the user's draft order, their imports and the company's reports.",
  },
  report: {
    uri: "ui://stockroom/report.html",
    title: "Sales report",
    description: "One sales report from get_report_status: its progress, or the finished report's KPIs, monthly chart and top products and customers.",
  },
  "records-table": {
    uri: "ui://stockroom/records-table.html",
    title: "Records table",
    description: "A short list as a table: the draft order (view_draft), an import's progress and failed rows (get_import_status), a business question's rows (answer_business_question) or recent events (list_recent_events).",
  },
  // Step 20.
  "plan-usage": {
    uri: "ui://stockroom/plan-usage.html",
    title: "Plan and usage",
    description: "The company's plan from get_my_plan: this month's usage against each limit, the plans to compare, and for an Owner or Admin an upgrade button that opens Stripe's checkout in the browser (never inside the widget).",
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
