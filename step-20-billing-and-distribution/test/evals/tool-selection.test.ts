import { describe, expect, it } from "vitest";
import { checkAgainstTools, grade, resultsTable, type EvalPrompt, type ListedTool } from "../../evals/tool-selection/grade";
import evalSet from "../../evals/tool-selection/prompts.json";
import dashboardSet from "../../evals/dashboard/prompts.json";
import billingSet from "../../evals/billing/prompts.json";
import { rpc } from "../integration/helpers/mcp";

// The tool-selection eval set in CI (npm test). No model here: that's
// `npm run evals`, which costs money and needs an API key. This keeps the
// set honest on every push: renaming a tool, an argument or an enum value,
// or moving a widget, fails the build until prompts.json says the same.

const prompts = evalSet.prompts as EvalPrompt[];
const dashboard = dashboardSet.prompts as EvalPrompt[];
const billing = billingSet.prompts as EvalPrompt[];

describe("tool-selection eval set", () => {
  it("has 30 prompts with unique ids, from managers and staff", () => {
    expect(prompts).toHaveLength(30);
    expect(new Set(prompts.map((p) => p.id)).size).toBe(30);
    expect(new Set(prompts.map((p) => p.persona))).toEqual(new Set(["manager", "staff"]));
  });

  it("names only tools, arguments and widgets the server really has", async () => {
    const { result } = await rpc("tools/list", {});
    expect(checkAgainstTools(prompts, result.tools as ListedTool[])).toEqual([]);
  });

});

describe("dashboard eval set (step 19)", () => {
  it("has 20 prompts with unique ids", () => {
    expect(dashboard).toHaveLength(20);
    expect(new Set(dashboard.map((p) => p.id)).size).toBe(20);
  });

  it("names only tools, arguments and widgets the server really has", async () => {
    const { result } = await rpc("tools/list", {});
    expect(checkAgainstTools(dashboard, result.tools as ListedTool[])).toEqual([]);
  });

  it("covers every widget the server has, with the billing set (step 20)", async () => {
    const { result } = await rpc("tools/list", {});
    const all = new Set((result.tools as ListedTool[]).map((t) => t._meta?.ui?.resourceUri?.split("/").pop()?.replace(".html", "")).filter(Boolean));
    expect(all.size).toBe(9);
    expect(new Set([...dashboard, ...billing].map((p) => p.expect.widget).filter(Boolean))).toEqual(all);
  });
});

describe("billing eval set (step 20)", () => {
  it("names only tools, arguments and widgets the server really has", async () => {
    const { result } = await rpc("tools/list", {});
    expect(checkAgainstTools(billing, result.tools as ListedTool[])).toEqual([]);
  });
});

describe("grading", () => {
  const expectation = { tool: "list_orders", acceptable: ["answer_business_question"], args: { customer: "corner" } };

  it("passes the right first tool with matching arguments, case-insensitively", () => {
    expect(grade(expectation, [{ name: "list_orders", input: { customer: "Corner Market" } }]).pass).toBe(true);
    expect(grade(expectation, [{ name: "answer_business_question", input: { question: "customer_orders" } }]).pass).toBe(true);
  });

  it("fails a wrong first tool, missing arguments, or no call", () => {
    expect(grade(expectation, [{ name: "get_sales_summary", input: {} }, { name: "list_orders", input: { customer: "Corner" } }])).toMatchObject({ pass: false, firstTool: "get_sales_summary" });
    expect(grade(expectation, [{ name: "list_orders", input: {} }]).reason).toContain("customer");
    expect(grade(expectation, [])).toMatchObject({ pass: false, firstTool: null, reason: "no tool called" });
    expect(grade({ tool: "start_sales_report", args: { year: 2025 } }, [{ name: "start_sales_report", input: { year: 2024 } }]).pass).toBe(false);
  });

  it("writes a results table with the pass rate", () => {
    const table = resultsTable([{ prompt: prompts[0]!, grade: { pass: true, firstTool: "list_orders", reason: "" }, widget: "orders-table" }], "Run");
    expect(table).toContain("| 1 | Show me our latest orders. | list_orders | list_orders | orders-table | pass |");
    expect(table).toContain("1 of 1 passed (100%)");
  });
});
