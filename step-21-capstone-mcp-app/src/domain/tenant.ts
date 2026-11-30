import type { MemberRole, Membership } from "./entities/membership";

// The tenant module (step 07): who a request is for, resolved ONCE per
// request, and the helpers that put the company into every name the server
// stores or sends.
//
// Where each piece comes from:
//   orgId, userId  the verified access token. The user chose the company when
//                  they connected; a token speaks for that one company for its
//                  whole life. No tool, resource or prompt takes either as input.
//   role           the membership table, read on THIS request, so a removed or
//                  demoted member loses access on their next call even though
//                  their token is still valid. Membership decides which
//                  company's data a call may touch; the role decides what it
//                  may do there.
//   tier           the organization_database table (D1): shared or dedicated
//                  (TENANCY.md). Only the tenant router reads it; tools never do.

export type Tier = "shared" | "dedicated";

export interface TenantContext {
  orgId: string;
  userId: string;
  role: MemberRole;
  tier: Tier;
  /** Which Hyperdrive binding reaches this company's database (for the router only). */
  database: string;
  /** Ties logs and background work back to the request that started them. */
  requestId: string;
  /** The current membership: role and permissions, for permission checks. */
  membership: Membership;
}

/** Where a company's business data lives. No entry means the shared database. */
export interface TenantPlacement {
  tier: Tier;
  database: string;
}

export const SHARED_PLACEMENT: TenantPlacement = { tier: "shared", database: "HYPERDRIVE" };

export function tenantContext(membership: Membership, placement: TenantPlacement, requestId: string): TenantContext {
  return {
    orgId: membership.organizationId,
    userId: membership.userId,
    role: membership.role,
    tier: placement.tier,
    database: placement.database,
    requestId,
    membership,
  };
}

// A part of a key may not contain the separator, or "a" + "b:c" and "a:b" + "c"
// would build the same key, and one company's entry could shadow another's.
function part(value: string): string {
  if (!value || value.includes(":")) throw new Error(`A tenant key part must be non-empty and contain no ":" (got "${value}").`);
  return value;
}

/**
 * A Workers KV key (or cache key) for this company: org:<orgId>:<parts...>.
 * Every key the server stores is built here, so two companies can never share one.
 */
export function tenantKey(ctx: Pick<TenantContext, "orgId">, ...parts: string[]): string {
  if (parts.length === 0) throw new Error("tenantKey needs at least one part after the company.");
  return ["org", part(ctx.orgId), ...parts.map(part)].join(":");
}

/**
 * The name of this user's Durable Object in this company:
 * org:<orgId>:user:<userId>. Built from the verified context, never from tool input.
 */
export function tenantObjectName(ctx: Pick<TenantContext, "orgId" | "userId">): string {
  return tenantKey(ctx, "user", part(ctx.userId));
}

/**
 * What every queue message, Workflow run, task and event carries (steps 12 to
 * 15): whose work it is and which request started it. The handler re-checks
 * the user's membership and role in the database before acting on it,
 * because they may have been removed or demoted since.
 */
export interface TenantEnvelope {
  orgId: string;
  userId: string;
  requestId: string;
}

export function tenantEnvelope(ctx: Pick<TenantContext, "orgId" | "userId" | "requestId">): TenantEnvelope {
  return { orgId: ctx.orgId, userId: ctx.userId, requestId: ctx.requestId };
}

/** Reads an envelope back from untrusted storage (a queue body, Workflow params), refusing anything malformed. */
export function parseTenantEnvelope(value: unknown): TenantEnvelope {
  const v = value as Partial<TenantEnvelope> | null;
  const ok = (s: unknown) => typeof s === "string" && s.length > 0 && s.length <= 128 && !s.includes(":");
  if (!v || !ok(v.orgId) || !ok(v.userId) || typeof v.requestId !== "string" || v.requestId.length === 0 || v.requestId.length > 128) {
    throw new Error("Not a tenant envelope: it needs orgId, userId and requestId.");
  }
  return { orgId: v.orgId!, userId: v.userId!, requestId: v.requestId };
}

/**
 * The name of the company's own Durable Object (step 20's usage meter):
 * org:<orgId>, from the verified company only, so one company's usage can
 * never be counted in, or read from, another's.
 */
export function companyObjectName(ctx: Pick<TenantContext, "orgId">): string {
  return `org:${part(ctx.orgId)}`;
}
