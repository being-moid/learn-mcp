import type { ComponentType } from "react";
import OrderForm from "./order-form";
import OrdersTable from "./orders-table";
import SalesChart from "./sales-chart";
import TaskStatus from "./task-status";
import KpiCards from "./kpi-cards";
import RecordsTable from "./records-table";
import Report from "./report";
import SalesDashboard from "./sales-dashboard";
import PlanUsage from "./plan-usage";
import { mount } from "./shared";

// One bundle for every widget: React and the ext-apps SDK (with the zod
// it validates messages with) are most of the size, so building each widget
// separately would carry them three times. Each ui:// resource is this same
// script on a page whose root says which widget to show.
const WIDGETS: Record<string, ComponentType> = {
  "orders-table": OrdersTable,
  "sales-chart": SalesChart,
  "order-form": OrderForm,
  "task-status": TaskStatus,
  "kpi-cards": KpiCards,
  "sales-dashboard": SalesDashboard,
  report: Report,
  "records-table": RecordsTable,
  "plan-usage": PlanUsage,
};

const name = document.getElementById("root")?.dataset.widget ?? "";
const Widget = WIDGETS[name];
mount(Widget ? <Widget /> : <p className="error">Unknown widget "{name}".</p>);
