// npm run evals: sends each prompt in prompts.json to Claude through the
// Claude API's MCP connector, with this step's deployed server attached, and
// checks which tool the model called first. Writes a results table to
// evals/tool-selection/results/.
//
//   npm run evals                       all 30 prompts (live: costs a little per run)
//   npm run evals -- --read-only        skip prompts that change data
//   npm run evals -- --only draft-view,schema
//   npm run evals -- --set dashboard    the 20 dashboard prompts (evals/dashboard, step 19)
//   npm run evals -- --set billing      the 6 plan and upgrade prompts (evals/billing, step 20)
//   npm run evals -- --gate             exit 1 if the pass rate is below
//                                       baseline.json's minPassRate (the release gate, step 18)
//   npm run evals -- --dry-run          no model calls: checks every expected tool,
//                                       argument and widget against the server's tools/list
//
// Settings, from the environment or .dev.vars (git ignores it):
//   ANTHROPIC_API_KEY   your Claude API key (not needed for --dry-run)
//   EVAL_MCP_TOKEN      an OAuth access token for an EVAL account on this server, e.g.
//                       copied from the MCP Inspector after it signs in. Use a company
//                       made for evals: the model really calls the tools, so prompts
//                       marked "writes" record orders and drafts there. Destructive
//                       tools still stop for confirmation, so nothing is removed.
//   EVAL_MCP_URL        default https://learn-mcp-step-20.stockroom-mms.workers.dev/mcp
//   EVAL_MODEL          default claude-opus-5-5
//
// The token is sent only to the Claude API (as the MCP connector's
// authorization_token) and to EVAL_MCP_URL, and never printed or written.

import Anthropic from "@anthropic-ai/sdk";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { checkAgainstTools, grade, resultsTable, widgetOf, type EvalPrompt, type Grade, type ListedTool, type ToolCall } from "./grade.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const stepDir = path.resolve(here, "../..");
if (existsSync(path.join(stepDir, ".dev.vars"))) process.loadEnvFile(path.join(stepDir, ".dev.vars"));

const argv = process.argv.slice(2);
const dryRun = argv.includes("--dry-run");
const readOnly = argv.includes("--read-only");
const gate = argv.includes("--gate");
const set = argv.find((a, i) => argv[i - 1] === "--set") ?? "tool-selection";
if (!["tool-selection", "dashboard", "billing"].includes(set)) throw new Error('--set is "tool-selection" (default), "dashboard" or "billing"');
const setDir = path.resolve(here, "..", set);
const only = argv.find((a, i) => argv[i - 1] === "--only")?.split(",");

const MCP_URL = process.env.EVAL_MCP_URL ?? "https://learn-mcp-step-20.stockroom-mms.workers.dev/mcp";
const MODEL = process.env.EVAL_MODEL ?? "claude-opus-5-5";
const TOKEN = process.env.EVAL_MCP_TOKEN;
const SERVER_NAME = "stockroom";

const { prompts: allPrompts } = JSON.parse(readFileSync(path.join(setDir, "prompts.json"), "utf8")) as { prompts: EvalPrompt[] };
const prompts = allPrompts.filter((p) => (!only || only.includes(p.id)) && (!readOnly || !p.writes));

/** tools/list, as a stateless 2026-07-28 client: no handshake, version and capabilities on the request. */
async function listTools(): Promise<ListedTool[]> {
  if (!TOKEN) throw new Error("Set EVAL_MCP_TOKEN (an access token for an eval account on this server).");
  const res = await fetch(MCP_URL, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": "2026-07-28",
      "mcp-method": "tools/list",
      authorization: `Bearer ${TOKEN}`,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: { _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientCapabilities": {} } } }),
  });
  if (!res.ok) throw new Error(`tools/list answered ${res.status}: is EVAL_MCP_TOKEN current?`);
  const text = await res.text();
  // The answer may come as JSON or as one server-sent event.
  const json = JSON.parse(text.startsWith("{") ? text : text.split("\n").find((l) => l.startsWith("data:"))!.slice(5)) as { result: { tools: ListedTool[] } };
  return json.result.tools;
}

async function runOne(client: Anthropic, p: EvalPrompt): Promise<{ calls: ToolCall[]; usage: { input: number; output: number }; error?: string }> {
  try {
    const response = await client.beta.messages
      .stream({
        model: MODEL,
        max_tokens: 8000,
        thinking: { type: "adaptive" },
        betas: ["mcp-client-2025-11-20"],
        system: `You are the sales assistant for the user's company in Stockroom, a back-office app for distributors and retailers. Today is ${new Date().toISOString().slice(0, 10)}. Use the Stockroom tools to answer.`,
        mcp_servers: [{ type: "url", url: MCP_URL, name: SERVER_NAME, authorization_token: TOKEN }],
        tools: [{ type: "mcp_toolset", mcp_server_name: SERVER_NAME }],
        messages: [{ role: "user", content: p.prompt }],
      })
      .finalMessage();
    const calls = response.content.flatMap((b) => (b.type === "mcp_tool_use" ? [{ name: b.name, input: b.input }] : []));
    return { calls, usage: { input: response.usage.input_tokens, output: response.usage.output_tokens } };
  } catch (err) {
    return { calls: [], usage: { input: 0, output: 0 }, error: err instanceof Error ? err.message : String(err) };
  }
}

async function main() {
  if (dryRun && !TOKEN) {
    // Without a token, check the file's shape only; npm test checks it against the real tools/list.
    console.log(`${allPrompts.length} prompts, ids unique: ${new Set(allPrompts.map((p) => p.id)).size === allPrompts.length}. Set EVAL_MCP_TOKEN to check them against the server.`);
    return;
  }
  const tools = await listTools();
  const problems = checkAgainstTools(allPrompts, tools);
  if (problems.length) {
    console.error(`The eval set doesn't match the server's tools:\n  ${problems.join("\n  ")}`);
    process.exit(1);
  }
  if (dryRun) {
    console.log(`All ${allPrompts.length} prompts match ${tools.length} tools on ${MCP_URL}.`);
    return;
  }
  if (!process.env.ANTHROPIC_API_KEY) throw new Error("Set ANTHROPIC_API_KEY in .dev.vars or the environment.");

  const client = new Anthropic();
  const byName = new Map(tools.map((t) => [t.name, t]));
  const rows: Array<{ prompt: EvalPrompt; grade: Grade; widget: string | null; calls: ToolCall[] }> = [];
  let input = 0;
  let output = 0;
  // Three at a time: quick, and well inside the server's 120 calls a minute per user.
  for (let i = 0; i < prompts.length; i += 3) {
    const batch = prompts.slice(i, i + 3);
    const results = await Promise.all(batch.map((p) => runOne(client, p)));
    batch.forEach((p, j) => {
      const r = results[j]!;
      input += r.usage.input;
      output += r.usage.output;
      const g = r.error ? { pass: false, firstTool: null, reason: `API error: ${r.error.slice(0, 120)}` } : grade(p.expect, r.calls);
      rows.push({ prompt: p, grade: g, widget: g.firstTool ? widgetOf(byName.get(g.firstTool)) : null, calls: r.calls });
      console.log(`${g.pass ? "pass" : "FAIL"}  ${p.id}${g.pass ? "" : `: ${g.reason}`}`);
    });
  }

  const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-");
  const outDir = path.join(setDir, "results");
  mkdirSync(outDir, { recursive: true });
  const table = resultsTable(rows, `Automated run (${set}): ${MODEL} through the MCP connector, ${new Date().toISOString().slice(0, 10)}`);
  writeFileSync(path.join(outDir, `${stamp}-${MODEL}.md`), `${table}\nServer: ${MCP_URL}. Tokens: ${input} in, ${output} out.\n`);
  // The calls without their arguments' values for writes: names and argument keys are enough to debug selection.
  writeFileSync(path.join(outDir, `${stamp}-${MODEL}.json`), JSON.stringify({ model: MODEL, server: MCP_URL, rows: rows.map((r) => ({ id: r.prompt.id, ...r.grade, widget: r.widget, calls: r.calls })) }, null, 2));
  const passed = rows.filter((r) => r.grade.pass).length;
  console.log(`\n${passed}/${rows.length} passed. Tokens: ${input} in, ${output} out. Results in evals/${set}/results/.`);
  if (process.env.GITHUB_STEP_SUMMARY) writeFileSync(process.env.GITHUB_STEP_SUMMARY, `${table}\n`, { flag: "a" });
  if (gate) {
    const { minPassRate } = JSON.parse(readFileSync(path.join(here, "baseline.json"), "utf8")) as { minPassRate: number };
    const rate = passed / Math.max(rows.length, 1);
    if (rate < minPassRate) {
      console.error(`Release blocked: pass rate ${(rate * 100).toFixed(0)}% is below the baseline of ${(minPassRate * 100).toFixed(0)}% (evals/tool-selection/baseline.json).`);
      process.exit(1);
    }
    console.log(`Gate passed: ${(rate * 100).toFixed(0)}% >= ${(minPassRate * 100).toFixed(0)}%.`);
  }
}

await main();
