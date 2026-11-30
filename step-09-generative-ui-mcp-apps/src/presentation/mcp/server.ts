import { McpServer } from "@modelcontextprotocol/server";
import type { Services } from "../../composition";
import { registerTools } from "./tools";
import { registerWidgets } from "./widgets";

// Builds the McpServer for one request. Each request gets its own server and
// its own services (built by the composition root), so nothing from one
// request (arguments, results, registrations) can leak into another, and any
// copy of the Worker can answer any request.
//
// Tools, and from step 09 the MCP Apps widgets as ui:// resources (the
// notes' resources and prompt went in step 05).
export function createServer(services: Services): McpServer {
  const server = new McpServer({ name: "learn-mcp-step-09", version: "0.1.0" });
  registerTools(server, services);
  registerWidgets(server);
  return server;
}
