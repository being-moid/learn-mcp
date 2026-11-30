import type { ComponentType } from "react";
import InventoryDashboard from "./inventory-dashboard";
import PoCard from "./po-card";
import RecordsTable from "./records-table";
import ReorderForm from "./reorder-form";
import StockTable from "./stock-table";
import { mount } from "./shared";

// One bundle for every screen: React and the ext-apps SDK are most of the
// size, so building each separately would carry them five times. Each ui://
// resource is this same script on a page whose root says which to show.
const WIDGETS: Record<string, ComponentType> = {
  "stock-table": StockTable,
  "reorder-form": ReorderForm,
  "po-card": PoCard,
  "inventory-dashboard": InventoryDashboard,
  "records-table": RecordsTable,
};

const name = document.getElementById("root")?.dataset.widget ?? "";
const Widget = WIDGETS[name];
mount(Widget ? <Widget /> : <p className="error">Unknown widget "{name}".</p>);
