import { describe, expect, it } from "vitest";
import { chooseMonth, monthLabel, previousMonth, salesKpis } from "../../../src/domain/dashboard";

const totals = [
  { key: "2025-12", orders: 4, revenue: 400 },
  { key: "2026-01", orders: 2, revenue: 300 },
  { key: "2026-02", orders: 3, revenue: 330 },
];

describe("dashboard KPIs", () => {
  it("names months and steps back across a year", () => {
    expect(monthLabel("2026-02")).toBe("February 2026");
    expect(previousMonth("2026-01")).toBe("2025-12");
    expect(previousMonth("2026-10")).toBe("2026-09");
  });

  it("uses the asked month, else the current one with orders, else the latest with sales", () => {
    expect(chooseMonth(totals, "2026-02-14", "2026-01")).toEqual({ month: "2026-01", defaulted: false });
    expect(chooseMonth(totals, "2026-02-14")).toEqual({ month: "2026-02", defaulted: false });
    expect(chooseMonth(totals, "2026-03-01")).toEqual({ month: "2026-02", defaulted: true });
    expect(chooseMonth([], "2026-03-01")).toEqual({ month: "2026-03", defaulted: false });
  });

  it("works out revenue, orders, average order and year to date, with changes on the month before", () => {
    const kpis = Object.fromEntries(salesKpis(totals, "2026-02").map((k) => [k.id, k]));
    expect(kpis.revenue).toMatchObject({ value: 330, change: 10, hint: "vs January" });
    expect(kpis.orders).toMatchObject({ value: 3, change: 50 });
    expect(kpis.average_order).toMatchObject({ value: 110, change: -26.7 }); // 150 -> 110
    expect(kpis.year_to_date).toMatchObject({ label: "Revenue 2026 to date", value: 630, change: 110 }); // 300 -> 630
  });

  it("has nothing to compare with in January's year to date, or after an empty month", () => {
    const jan = Object.fromEntries(salesKpis(totals, "2026-01").map((k) => [k.id, k]));
    expect(jan.year_to_date.change).toBeNull();
    expect(jan.revenue.change).toBe(-25); // vs December 2025
    const after = Object.fromEntries(salesKpis([{ key: "2026-05", orders: 1, revenue: 10 }], "2026-05").map((k) => [k.id, k]));
    expect(after.revenue.change).toBeNull();
  });
});
