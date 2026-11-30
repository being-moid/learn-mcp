import { describe, expect, it } from "vitest";
import { checkAgainstTools, grade, type EvalPrompt, type ListedTool } from "../../evals/grade";
import evalSet from "../../evals/prompts.json";
import { rpc } from "../integration/helpers/mcp";

// Stockroom Inventory's eval set in CI (npm test). No model here (that's
// npm run evals): this keeps the 25 prompts honest on every push, so renaming
// a tool, an argument, an enum value or a screen fails the build until
// evals/prompts.json says the same.

const prompts = evalSet.prompts as EvalPrompt[];

describe("inventory eval set", () => {
  it("has 25 prompts with unique ids, from staff and managers", () => {
    expect(prompts).toHaveLength(25);
    expect(new Set(prompts.map((p) => p.id)).size).toBe(25);
    expect(new Set(prompts.map((p) => p.persona))).toEqual(new Set(["manager", "staff"]));
  });

  it("names only tools, arguments and screens the server really has", async () => {
    const { result } = await rpc("tools/list", {});
    expect(checkAgainstTools(prompts, result.tools as ListedTool[])).toEqual([]);
  });

  it("covers every screen", async () => {
    const { result } = await rpc("tools/list", {});
    const screens = new Set((result.tools as ListedTool[]).map((t) => t._meta?.ui?.resourceUri?.split("/").pop()?.replace(".html", "")).filter(Boolean));
    expect(new Set(prompts.map((p) => p.expect.widget).filter(Boolean))).toEqual(screens);
  });

  it("grades the first call, its arguments, and acceptable alternatives", () => {
    const expect_ = prompts.find((p) => p.id === "sale")!.expect;
    expect(grade(expect_, [{ name: "record_stock_movement", input: { sku: "RICE-5KG", kind: "sale", quantity: 3 } }]).pass).toBe(true);
    expect(grade(expect_, [{ name: "record_stock_movement", input: { sku: "RICE-5KG", kind: "receipt", quantity: 3 } }]).pass).toBe(false);
    expect(grade(prompts.find((p) => p.id === "low")!.expect, [{ name: "inventory_dashboard", input: {} }]).pass).toBe(true);
  });
});
