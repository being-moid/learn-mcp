// Grading for the tool-selection evals (step 17). Plain TypeScript with no
// imports, so the runner (Node) and the CI test (Workers runtime) share it.

export interface Expectation {
  /** The tool the model should call first. */
  tool: string;
  /** Other first tools that are also a right answer. */
  acceptable?: string[];
  /** Arguments that must be present: strings match case-insensitively as a substring, others exactly. */
  args?: Record<string, unknown>;
  /** The MCP Apps widget the host should show with the result (from the tool's _meta.ui). */
  widget?: string;
}

export interface EvalPrompt {
  id: string;
  persona: "manager" | "staff";
  prompt: string;
  /** Changes data in the eval company when run live. */
  writes?: boolean;
  expect: Expectation;
}

export interface ToolCall {
  name: string;
  input: unknown;
}

export interface Grade {
  pass: boolean;
  /** The tool the model called first, or null if it called none. */
  firstTool: string | null;
  /** Why it failed, in a few words; "" when it passed. */
  reason: string;
}

/** Grades one prompt: the first tool call must be the expected (or an acceptable) tool, with the expected arguments. */
export function grade(expect: Expectation, calls: ToolCall[]): Grade {
  const first = calls[0];
  if (!first) return { pass: false, firstTool: null, reason: "no tool called" };
  const allowed = [expect.tool, ...(expect.acceptable ?? [])];
  if (!allowed.includes(first.name)) return { pass: false, firstTool: first.name, reason: `called ${first.name}, expected ${allowed.join(" or ")}` };
  // Arguments are only checked when the model chose the main expected tool:
  // an acceptable alternative has a different schema.
  if (first.name === expect.tool && expect.args) {
    const input = (first.input ?? {}) as Record<string, unknown>;
    for (const [key, want] of Object.entries(expect.args)) {
      const got = input[key];
      const ok = typeof want === "string" ? typeof got === "string" && got.toLowerCase().includes(want.toLowerCase()) : JSON.stringify(got) === JSON.stringify(want);
      if (!ok) return { pass: false, firstTool: first.name, reason: `${key} was ${JSON.stringify(got)}, expected ${JSON.stringify(want)}` };
    }
  }
  return { pass: true, firstTool: first.name, reason: "" };
}

/** A results table in Markdown: one row per prompt, then the pass rate. */
export function resultsTable(rows: Array<{ prompt: EvalPrompt; grade: Grade; widget: string | null }>, title: string): string {
  const esc = (s: string) => s.replace(/\|/g, "\\|").replace(/\n/g, " ");
  const passed = rows.filter((r) => r.grade.pass).length;
  return [
    `## ${title}`,
    "",
    "| # | Prompt | Expected | Called | Widget | Result |",
    "| --- | --- | --- | --- | --- | --- |",
    ...rows.map((r, i) =>
      `| ${i + 1} | ${esc(r.prompt.prompt.split("\n")[0]!)} | ${r.prompt.expect.tool} | ${r.grade.firstTool ?? "(none)"} | ${r.widget ?? "-"} | ${r.grade.pass ? "pass" : `FAIL: ${esc(r.grade.reason)}`} |`,
    ),
    "",
    `**${passed} of ${rows.length} passed (${Math.round((passed / Math.max(rows.length, 1)) * 100)}%).**`,
    "",
  ].join("\n");
}

/** What the checks need from a tools/list entry. */
export interface ListedTool {
  name: string;
  inputSchema?: { properties?: Record<string, { enum?: unknown[] }> };
  _meta?: { ui?: { resourceUri?: string } };
}


/** The widget a tool shows: the name at the end of its ui:// resource URI. */
export const widgetOf = (tool: ListedTool | undefined) => tool?._meta?.ui?.resourceUri?.split("/").pop()?.replace(/\.html$/, "") ?? null;

/** Every expected tool, argument (and enum value) and widget, checked against a tools/list answer. */
export function checkAgainstTools(allPrompts: EvalPrompt[], tools: ListedTool[]): string[] {
  const byName = new Map(tools.map((t) => [t.name, t]));
  const problems: string[] = [];
  for (const p of allPrompts) {
    for (const name of [p.expect.tool, ...(p.expect.acceptable ?? [])]) if (!byName.has(name)) problems.push(`${p.id}: no tool named ${name}`);
    const tool = byName.get(p.expect.tool);
    for (const [key, want] of Object.entries(p.expect.args ?? {})) {
      const prop = tool?.inputSchema?.properties?.[key];
      if (!prop) problems.push(`${p.id}: ${p.expect.tool} has no argument ${key}`);
      else if (prop.enum && !prop.enum.includes(want)) problems.push(`${p.id}: ${key}=${JSON.stringify(want)} isn't one of ${prop.enum.join(", ")}`);
    }
    if ((p.expect.widget ?? null) !== widgetOf(tool)) problems.push(`${p.id}: expected widget ${p.expect.widget ?? "none"}, ${p.expect.tool} shows ${widgetOf(tool) ?? "none"}`);
  }
  return problems;
}

