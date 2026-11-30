import { McpServer } from "@modelcontextprotocol/server";
import type { Services } from "../../composition";
import { registerTools } from "./tools";
import { registerSkills } from "./skills";
import { registerEvents } from "./events";
import { registerTasks } from "./tasks";
import { registerWidgets } from "./widgets";

// Builds the McpServer for one request. Each request gets its own server and
// its own services (built by the composition root), so nothing from one
// request (arguments, results, registrations) can leak into another, and any
// copy of the Worker can answer any request.
//
// Tools, the MCP Apps widgets as ui:// resources (step 09), and skills
// (Skills over MCP, step 10) as skill:// resources with skills/list and
// skills/get. The notes' resources and prompt went in step 05.
export function createServer(services: Services): McpServer {
  const server = new McpServer({ name: "learn-mcp-step-18", version: "0.1.0" });
  registerTools(server, services);
  registerWidgets(server);
  registerSkills(server, services);
  registerTasks(server, services);
  registerEvents(server, services);
  return server;
}
