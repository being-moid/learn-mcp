import type { AuthInfo } from "@modelcontextprotocol/server";
import type { Principal } from "../../domain/entities/principal";
import type { TenantContext } from "../../domain/tenant";

// Carries the caller (who they are, and their tenant context: company, user,
// current role and permissions, tier) from the checks in index.ts to the per-request factory
// (handler.ts). The MCP SDK passes `authInfo` from
// handler.fetch(request, { authInfo }) through to the factory as ctx.authInfo.

export interface Caller {
  principal: Principal;
  tenant: TenantContext;
}

export function callerToAuthInfo(caller: Caller, token = ""): AuthInfo {
  return {
    token,
    clientId: caller.principal.kind === "user" ? caller.principal.userId : "anonymous",
    scopes: [],
    extra: { caller },
  };
}

/**
 * Fails closed: a request that reached the MCP handler without having been
 * authenticated and checked is a bug, never "anonymous by default".
 */
export function callerFromAuthInfo(authInfo: AuthInfo | undefined): Caller {
  const caller = authInfo?.extra?.caller as Caller | undefined;
  if (!caller?.principal || !caller.tenant) throw new Error("MCP request reached the handler without an authenticated, checked caller");
  return caller;
}
