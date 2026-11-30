import { afterEach, describe, expect, it, vi } from "vitest";
import { flat, inSpan } from "../../src/infrastructure/observability/telemetry";
import { callTool } from "../integration/helpers/mcp";
import { addMember, createAccount, issueAccessToken, registerClient } from "../integration/helpers/oauth";

// The structured tool-call log (step 17): one JSON line per call that Workers
// Logs can filter and count, with the fields OBSERVABILITY.md promises and
// nothing a log mustn't hold.

afterEach(() => vi.restoreAllMocks());

function captureLogs() {
  const lines: Array<{ level: string; line: string }> = [];
  for (const level of ["log", "warn", "error"] as const) vi.spyOn(console, level).mockImplementation((...a: unknown[]) => void lines.push({ level, line: a.map(String).join(" ") }));
  return () => lines.filter((l) => l.line.includes('"event":"tool_call"')).map((l) => ({ console: l.level, ...JSON.parse(l.line) }));
}

describe("tool_call logs", () => {
  it("log tool, company, user, request, outcome, error type and duration for every call", async () => {
    const owner = await createAccount("Logged Owner");
    const client = await registerClient();
    const member = await addMember(owner, "Logged Member");
    const memberToken = await issueAccessToken(member, client, owner.organizationId);
    const toolCalls = captureLogs();

    await callTool("list_orders", { customer: "Secret Customer Name" }, memberToken);
    await callTool("create_role", { name: "Not allowed", permissions: ["sales:read"] }, memberToken);
    await callTool("create_order", { customer: "Nobody", lines: [{ product: "Olive Oil 1L", quantity: 1 }] }, memberToken);

    const [ok, forbidden, refused] = toolCalls();
    expect(ok).toMatchObject({ console: "log", level: "info", event: "tool_call", tool: "list_orders", kind: "read", org: owner.organizationId, user: member.userId, tier: "shared", outcome: "ok", errorType: null });
    expect(ok.requestId).toEqual(expect.any(String));
    expect(ok.durationMs).toEqual(expect.any(Number));
    expect(forbidden).toMatchObject({ console: "warn", level: "warn", tool: "create_role", kind: "write", outcome: "forbidden", errorType: "permission" });
    expect(refused).toMatchObject({ tool: "create_order", outcome: "refused", errorType: "not_found" });
    // No arguments, results, emails or tokens.
    const all = JSON.stringify(toolCalls());
    for (const s of ["Secret Customer Name", "Nobody", member.email, memberToken]) expect(all).not.toContain(s);
  });
});

describe("telemetry helpers", () => {
  it("inSpan runs the work, and passes errors through, where the runtime has no tracing", async () => {
    expect(await inSpan("test span", { a: 1 }, async () => 42)).toBe(42);
    await expect(inSpan("failing span", {}, async () => Promise.reject(new Error("boom")))).rejects.toThrow("boom");
  });

  it("flat turns nested values into JSON text", () => {
    expect(flat({ a: "x", b: 2, c: { d: 1 }, e: null })).toEqual({ a: "x", b: 2, c: '{"d":1}', e: null });
  });
});
