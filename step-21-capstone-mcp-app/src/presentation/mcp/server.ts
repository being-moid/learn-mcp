import { McpServer } from "@modelcontextprotocol/server";
import type { Services } from "../../composition";
import { registerTools } from "./tools";
import { registerWidgets } from "./widgets";

// Builds the McpServer for one request. Each request gets its own server and
// its own services (built by the composition root), so nothing from one
// request (arguments, results, registrations) can leak into another, and any
// copy of the Worker can answer any request.
//
// Stockroom Inventory (step 21): tools, and the MCP Apps screens as ui://
// resources. No skills, tasks or events: DESIGN.md says why each was left out.
export function createServer(services: Services): McpServer {
  const server = new McpServer({ name: "stockroom-inventory", version: "0.1.0" });
  registerTools(server, services);
  registerWidgets(server);
  return server;
}
