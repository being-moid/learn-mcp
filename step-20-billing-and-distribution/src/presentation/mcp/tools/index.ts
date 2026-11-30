import type { McpServer } from "@modelcontextprotocol/server";
import type { Services } from "../../../composition";
import type { Tool } from "../tool-kit";
import { adminTools } from "./admin";
import { billingTools } from "./billing";
import { dashboardTools } from "./dashboard";
import { companyTools } from "./company";
import { databaseTools } from "./database";
import { draftTools } from "./drafts";
import { eventTools } from "./events";
import { importTools } from "./imports";
import { reportTools } from "./reports";
import { orderTools } from "./orders";
import { policyTools } from "./policies";
import { salesTools } from "./sales";

/**
 * Every tool this server offers, one group per feature. All are listed for
 * every caller; each one checks its declared permission against the caller's
 * current role on every call and refuses with a clear message if it's missing.
 */
export const tools: Tool[] = [...dashboardTools, ...salesTools, ...orderTools, ...draftTools, ...importTools, ...reportTools, ...eventTools, ...policyTools, ...databaseTools, ...companyTools, ...adminTools, ...billingTools];

export function registerTools(server: McpServer, services: Services): void {
  for (const tool of tools) tool.register(server, services);
}
