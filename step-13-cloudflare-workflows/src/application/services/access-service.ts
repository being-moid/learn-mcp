import type { Principal } from "../../domain/entities/principal";
import type { MembershipReader } from "../../domain/ports/persistence/membership-reader";
import type { TenantPlacementReader } from "../../domain/ports/persistence/tenant-placement-reader";
import { SHARED_PLACEMENT, tenantContext, type TenantContext } from "../../domain/tenant";

// Decides whether an authenticated caller may use the server right now.
//
// The access token says who the caller is and which organization they chose
// when they connected. It can stay valid for up to an hour, so it can't be
// trusted to say they still belong there: this service asks the database on
// every request. A removed member is refused on their very next call, and a
// demoted one gets their new role's permissions on it.
//
// When access is allowed, this is also where the request's tenant context is
// resolved, once: the company and user from the token, the role from the
// membership just read, and the tier from organization_database (step 07).

export type AccessDecision =
  | { allowed: true; tenant: TenantContext }
  | { allowed: false; reason: "not_signed_in" | "not_a_member" };

export class AccessService {
  constructor(
    private readonly memberships: MembershipReader,
    /** Optional so callers that only need the yes/no (tests of membership) can leave it out: shared then. */
    private readonly placements?: TenantPlacementReader,
  ) {}

  async check(principal: Principal, requestId: string = crypto.randomUUID()): Promise<AccessDecision> {
    if (principal.kind !== "user") return { allowed: false, reason: "not_signed_in" };
    const membership = await this.memberships.find(principal.userId, principal.organizationId);
    if (!membership) return { allowed: false, reason: "not_a_member" };
    const placement = this.placements ? await this.placements.placementOf(membership.organizationId) : SHARED_PLACEMENT;
    return { allowed: true, tenant: tenantContext(membership, placement, requestId) };
  }
}
