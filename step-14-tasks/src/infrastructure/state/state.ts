import type { UserStateStore } from "../../domain/ports/state/user-state";
import { tenantObjectName, type TenantContext } from "../../domain/tenant";
import type { UserState } from "./user-state";

/**
 * The caller's own UserState object. Its name comes only from the verified
 * company and user (tenantObjectName: org:<orgId>:user:<userId>), so the same
 * person in two companies has two objects, and no tool input can point at
 * someone else's.
 */
export function userStateFor(namespace: DurableObjectNamespace<UserState>, tenant: Pick<TenantContext, "orgId" | "userId">): UserStateStore {
  return namespace.get(namespace.idFromName(tenantObjectName(tenant))) as unknown as UserStateStore;
}
