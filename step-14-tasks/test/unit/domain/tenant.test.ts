import { describe, expect, it } from "vitest";
import { parseTenantEnvelope, tenantEnvelope, tenantKey, tenantObjectName } from "../../../src/domain/tenant";
import { routeTenant } from "../../../src/infrastructure/persistence/neon/tenant-router";

const a = { orgId: "orgA", userId: "userA", requestId: "req-1" };

describe("tenant helpers", () => {
  it("tenantKey starts every key with the company", () => {
    expect(tenantKey(a, "settings")).toBe("org:orgA:settings");
    expect(tenantKey(a, "limits", "daily")).toBe("org:orgA:limits:daily");
    expect(tenantKey({ orgId: "orgB" }, "settings")).not.toBe(tenantKey(a, "settings"));
  });

  it("tenantKey refuses parts that could forge another key", () => {
    // Without this, company "a" + part "b:settings" would equal company "a:b" + "settings".
    expect(() => tenantKey(a, "x:settings")).toThrow(/no ":"/);
    expect(() => tenantKey({ orgId: "orgA:evil" }, "settings")).toThrow();
    expect(() => tenantKey(a, "")).toThrow();
    expect(() => tenantKey(a)).toThrow(/at least one part/);
  });

  it("tenantObjectName names one user's object in one company", () => {
    expect(tenantObjectName(a)).toBe("org:orgA:user:userA");
    expect(tenantObjectName({ orgId: "orgB", userId: "userA" })).not.toBe(tenantObjectName(a));
  });

  it("an envelope carries company, user and request, and is checked when read back", () => {
    const envelope = tenantEnvelope(a);
    expect(envelope).toEqual({ orgId: "orgA", userId: "userA", requestId: "req-1" });
    expect(parseTenantEnvelope(JSON.parse(JSON.stringify(envelope)))).toEqual(envelope);
    for (const bad of [null, {}, { orgId: "orgA", userId: "userA" }, { orgId: "", userId: "u", requestId: "r" }, { orgId: "a:b", userId: "u", requestId: "r" }]) {
      expect(() => parseTenantEnvelope(bad), JSON.stringify(bad)).toThrow(/Not a tenant envelope/);
    }
  });
});

describe("tenant router", () => {
  const bindings = { HYPERDRIVE: { connectionString: "postgres://shared" }, HYPERDRIVE_ENTERPRISE: { connectionString: "postgres://enterprise" } };

  it("routes shared and dedicated companies to their own binding", () => {
    expect(routeTenant({ tier: "shared", database: "HYPERDRIVE" }, bindings)).toBeDefined();
    expect(routeTenant({ tier: "dedicated", database: "HYPERDRIVE_ENTERPRISE" }, bindings)).toBeDefined();
  });

  it("refuses an unknown binding instead of falling back to the shared database", () => {
    expect(() => routeTenant({ tier: "dedicated", database: "HYPERDRIVE_GONE" }, bindings)).toThrow(/No tenant database/);
    // A binding that exists but isn't a tenant database (the projector's) is refused too.
    expect(() => routeTenant({ tier: "dedicated", database: "HYPERDRIVE_PROJECTOR" }, { ...bindings, HYPERDRIVE_PROJECTOR: { connectionString: "x" } })).toThrow();
  });
});
