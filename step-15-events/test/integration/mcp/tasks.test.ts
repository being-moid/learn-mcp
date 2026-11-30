import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { rpc } from "../helpers/mcp";
import { addMember, createAccount, issueAccessToken, registerClient } from "../helpers/oauth";

// MCP Tasks (step 14) in front of the report Workflow, end to end in the
// test runtime: a task-capable client gets a task handle, follows it with
// tasks/get, answers input_required with tasks/update, and can cancel it.

const TASKS = { "io.modelcontextprotocol/clientCapabilities": { extensions: { "io.modelcontextprotocol/tasks": {} } } };

async function until<T>(read: () => Promise<T>, done: (v: T) => boolean, ms = 25_000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const v = await read();
    if (done(v) || Date.now() > deadline) return v;
    await new Promise((r) => setTimeout(r, 300));
  }
}

async function company(name: string) {
  const owner = await createAccount(`${name} Owner`);
  const client = await registerClient();
  const ownerToken = await issueAccessToken(owner, client);
  const member = await addMember(owner, `${name} Member`);
  const memberToken = await issueAccessToken(member, client, owner.organizationId);
  return { owner, ownerToken, member, memberToken };
}

const generate = (from: string, to: string, token: string, tasks = true) =>
  rpc("tools/call", { name: "generate_sales_report", arguments: { from_month: from, to_month: to }, ...(tasks ? { _meta: TASKS } : {}) }, "generate_sales_report", token);
// Task methods carry the task ID in the Mcp-Name header too (the spec's routing headers).
const get = (taskId: string, token: string) => rpc("tasks/get", { taskId }, taskId, token);

describe("Tasks", () => {
  it("declares the extension", async () => {
    const discover = await rpc("server/discover", {});
    expect(JSON.stringify(discover)).toContain("io.modelcontextprotocol/tasks");
  });

  it("a task-capable client gets a task handle at once, and the report as the task's result", async () => {
    const a = await company("Tasker");
    const created = (await generate("2026-01", "2026-06", a.memberToken)).result;
    expect(created).toMatchObject({ resultType: "task", status: "working", pollIntervalMs: 3000 });
    expect(created.taskId).toMatch(/^rep_/);

    const done = await until(() => get(created.taskId, a.memberToken), (m) => m.result?.status === "completed");
    expect(done.result).toMatchObject({ resultType: "complete", status: "completed", taskId: created.taskId });
    expect(done.result.result.structuredContent.summary).toMatchObject({ orders: 4, revenue: 102.44 });
    expect(done.result.result.content[0].text).toContain("102.44 revenue");
  }, 60_000);

  it("a client without Tasks gets an ordinary result with the report ID (the fallback)", async () => {
    const a = await company("Plain");
    const res = (await generate("2026-01", "2026-03", a.memberToken, false)).result;
    expect(res.resultType).toBe("complete");
    expect(res.structuredContent.reportId).toMatch(/^rep_/);
    expect(res.content[0].text).toContain("get_report_status");
  });

  it("over 12 months asks to confirm (input_required), and continues after tasks/update", async () => {
    const a = await company("Confirmer");
    const { taskId } = (await generate("2025-01", "2026-06", a.memberToken)).result;
    const waiting = await until(() => get(taskId, a.memberToken), (m) => m.result?.status === "input_required");
    expect(waiting.result.inputRequests["confirm-size"]).toMatchObject({ method: "elicitation/create", params: { mode: "form" } });

    // Only the starter may answer: the owner of the same company is refused.
    expect((await rpc("tasks/update", { taskId, inputResponses: { "confirm-size": { action: "accept", content: { confirm: true } } } }, taskId, a.ownerToken)).error).toBeDefined();
    const ack = await rpc("tasks/update", { taskId, inputResponses: { "confirm-size": { action: "accept", content: { confirm: true } } } }, taskId, a.memberToken);
    expect(ack.result).toEqual(expect.objectContaining({ resultType: "complete" }));
    const done = await until(() => get(taskId, a.memberToken), (m) => m.result?.status === "completed");
    expect(done.result.status).toBe("completed");
  }, 60_000);

  it("cancels instead of continuing if the user was removed while it waited", async () => {
    const a = await company("Removed");
    const { taskId } = (await generate("2025-01", "2026-06", a.memberToken)).result;
    await until(() => get(taskId, a.memberToken), (m) => m.result?.status === "input_required");
    // The member answers yes, but is removed before the Workflow checks the answer.
    // (Sent straight to the run: the member's own tasks/update would be refused at the door once removed.)
    await env.AUTH_DB.prepare('DELETE FROM "member" WHERE "userId" = ? AND "organizationId" = ?').bind(a.member.userId, a.owner.organizationId).run();
    await (await env.SALES_REPORT.get(taskId)).sendEvent({ type: "confirmation", payload: { confirm: true, userId: a.member.userId } });
    const ended = await until(() => get(taskId, a.ownerToken), (m) => m.result?.status === "cancelled");
    expect(ended.result).toMatchObject({ status: "cancelled" });
    expect(ended.result.statusMessage).toContain("removed from the company while it waited");
  }, 60_000);

  it("tasks/cancel terminates the Workflow run, and the task reads cancelled", async () => {
    const a = await company("Canceller");
    const { taskId } = (await generate("2025-01", "2026-06", a.memberToken)).result;
    await until(() => get(taskId, a.memberToken), (m) => m.result?.status === "input_required");
    expect((await rpc("tasks/cancel", { taskId }, taskId, a.memberToken)).result).toEqual(expect.objectContaining({ resultType: "complete" }));
    const status = await until(
      async () => (await (await env.SALES_REPORT.get(taskId)).status()).status,
      (s) => s === "terminated",
    );
    expect(status).toBe("terminated");
    expect((await get(taskId, a.memberToken)).result.status).toBe("cancelled");
  }, 60_000);

  it("another company's task ID is refused by tasks/get, tasks/update and tasks/cancel, like an unknown one", async () => {
    const a = await company("Holder");
    const b = await company("Guesser");
    const { taskId } = (await generate("2026-01", "2026-02", a.memberToken)).result;
    for (const [method, params] of [
      ["tasks/get", { taskId }],
      ["tasks/update", { taskId, inputResponses: { "confirm-size": { action: "accept", content: { confirm: true } } } }],
      ["tasks/cancel", { taskId }],
    ] as const) {
      const theirs = await rpc(method, params, taskId, b.ownerToken);
      const unknown = await rpc(method, { ...params, taskId: "rep_aaaaaaaaaaaaaaaaaaaa" }, "rep_aaaaaaaaaaaaaaaaaaaa", b.ownerToken);
      expect(theirs.error?.code, method).toBe(-32602);
      expect(theirs.error.message.replace(taskId, "ID")).toBe(unknown.error.message.replace("rep_aaaaaaaaaaaaaaaaaaaa", "ID"));
    }
    // And A's run carried on unharmed.
    expect((await until(() => get(taskId, a.memberToken), (m) => m.result?.status === "completed")).result.status).toBe("completed");
  }, 60_000);
});
