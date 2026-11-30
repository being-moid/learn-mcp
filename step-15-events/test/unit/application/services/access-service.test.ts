import { describe, expect, it } from "vitest";
import { AccessService } from "../../../../src/application/services/access-service";
import { ANONYMOUS } from "../../../../src/domain/entities/principal";
import { InMemoryMembershipReader } from "../../../fakes/in-memory-membership-reader";
import { membership } from "../../../fakes/memberships";

describe("AccessService", () => {
  const memberships = new InMemoryMembershipReader();
  memberships.memberships.push(membership("u1", "o1", "owner"));
  const access = new AccessService(memberships);

  it("allows a current member and resolves their tenant context once: company, user, role, tier", async () => {
    expect(await access.check({ kind: "user", userId: "u1", organizationId: "o1" }, "req-1")).toEqual({
      allowed: true,
      tenant: {
        orgId: "o1",
        userId: "u1",
        role: membership("u1", "o1", "owner").role,
        tier: "shared",
        database: "HYPERDRIVE",
        requestId: "req-1",
        membership: membership("u1", "o1", "owner"),
      },
    });
  });

  it("takes the tier from the company's placement", async () => {
    const dedicated = new AccessService(memberships, { placementOf: async () => ({ tier: "dedicated", database: "HYPERDRIVE_ENTERPRISE" }) });
    const decision = await dedicated.check({ kind: "user", userId: "u1", organizationId: "o1" }, "req-2");
    expect(decision.allowed && decision.tenant).toMatchObject({ tier: "dedicated", database: "HYPERDRIVE_ENTERPRISE" });
  });

  it("refuses a user who isn't a member of the organization in their token", async () => {
    expect(await access.check({ kind: "user", userId: "u1", organizationId: "o2" })).toEqual({ allowed: false, reason: "not_a_member" });
    expect(await access.check({ kind: "user", userId: "u2", organizationId: "o1" })).toEqual({ allowed: false, reason: "not_a_member" });
  });

  it("refuses an anonymous caller", async () => {
    expect(await access.check(ANONYMOUS)).toEqual({ allowed: false, reason: "not_signed_in" });
  });
});
