import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { ImportConsumer, type QueueMessage } from "../../../../src/application/services/import-consumer";
import type { ImportMessage } from "../../../../src/domain/imports";
import { D1MembershipReader } from "../../../../src/infrastructure/persistence/d1/d1-membership-reader";
import { MemoryImportRepository } from "../../../../src/infrastructure/persistence/memory/memory-import-repository";
import { callTool } from "../../helpers/mcp";
import { addMember, createAccount, issueAccessToken, registerClient } from "../../helpers/oauth";

// Bulk imports (step 12). The first tests go end to end in the test
// runtime: the tool sends to the real (local) queue and the Worker's own
// queue() handler consumes it. The rest drive the consumer directly with
// hand-made messages, to pin down redelivery, envelopes and a user removed
// mid-import. The business database is the in-memory stand-in.

const CSV = ["customer,product,quantity", "Corner Market,Olive Oil 1L,3", "Nobody Ltd,Olive Oil 1L,1", "Corner Market,Moon Rock,2", "Old Town Grocer,Kettle Chips 150g,abc", "Bluebonnet Grocers,Kettle Chips 150g,6"].join("\n");

async function until<T>(read: () => Promise<T>, done: (v: T) => boolean, ms = 20_000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const v = await read();
    if (done(v) || Date.now() > deadline) return v;
    await new Promise((r) => setTimeout(r, 300));
  }
}

function message(body: unknown) {
  const m = { body, acked: false, retried: false, ack: () => void (m.acked = true), retry: () => void (m.retried = true) };
  return m as QueueMessage & { acked: boolean; retried: boolean };
}

describe("bulk_import_orders, end to end through the queue", () => {
  it("answers straight away with an ID, then the consumer records every row as done or failed", async () => {
    const owner = await createAccount("Importer");
    const token = await issueAccessToken(owner, await registerClient());
    const started = await callTool("bulk_import_orders", { csv: CSV }, token);
    expect(started.isError).toBeFalsy();
    expect(started.structuredContent).toMatchObject({ totalRows: 5, queuedRows: 4, unreadableRows: 1 });
    const importId = started.structuredContent.importId;
    expect(importId).toMatch(/^imp_[a-z0-9]{20}$/);

    const status = await until(
      () => callTool("get_import_status", { import_id: importId }, token),
      (s) => s.structuredContent?.status === "done",
    );
    expect(status.structuredContent).toMatchObject({ status: "done", totalRows: 5, doneRows: 2, failedRows: 3 });
    expect(status.structuredContent.failures.map((f: { rowNumber: number }) => f.rowNumber)).toEqual([2, 3, 4]);
    expect(status.content[0].text).toContain('row 2: No customer named "Nobody Ltd"');
    expect(status.content[0].text).toContain("row 4: quantity");
  }, 30_000);

  it("refuses a bad header or an over-size file before queueing anything", async () => {
    expect((await callTool("bulk_import_orders", { csv: "who,what\nA,B" })).content[0].text).toContain("The header must be customer,product,quantity");
    const big = "customer,product,quantity\n" + Array.from({ length: 1001 }, () => "Corner Market,Olive Oil 1L,1").join("\n");
    expect((await callTool("bulk_import_orders", { csv: big })).content[0].text).toContain("the limit is 1000");
  });

  it("an import is only its starter's: anyone else gets the same not-found as a made-up ID", async () => {
    const owner = await createAccount("Starter");
    const token = await issueAccessToken(owner, await registerClient());
    const { importId } = (await callTool("bulk_import_orders", { csv: CSV }, token)).structuredContent;
    const other = await createAccount("Snooper");
    const otherToken = await issueAccessToken(other, await registerClient());
    const theirs = await callTool("get_import_status", { import_id: importId }, otherToken);
    const madeUp = await callTool("get_import_status", { import_id: "imp_aaaaaaaaaaaaaaaaaaaa" }, otherToken);
    expect(theirs.isError).toBe(true);
    expect(theirs.content[0].text.replace(importId, "ID")).toBe(madeUp.content[0].text.replace("imp_aaaaaaaaaaaaaaaaaaaa", "ID"));
  });
});

describe("the import consumer", () => {
  async function setup(name: string) {
    const owner = await createAccount(`${name} Owner`);
    const member = await addMember(owner, `${name} Member`);
    const repo = new MemoryImportRepository(owner.organizationId);
    const consumer = new ImportConsumer({ memberships: new D1MembershipReader(env.AUTH_DB), repositoryFor: async () => repo });
    const importId = `imp_${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}`;
    const envelope = { orgId: owner.organizationId, userId: member.userId, requestId: "req-test" };
    await repo.create(importId, member.userId, 4, []);
    const body = (rows: number[]): ImportMessage => ({
      envelope,
      importId,
      rows: rows.map((n) => ({ rowNumber: n, customer: "Corner Market", product: "Olive Oil 1L", quantity: n })),
    });
    return { owner, member, repo, consumer, importId, body };
  }

  it("applies each row once: a redelivered message creates no second order", async () => {
    const { repo, consumer, importId, body } = await setup("Redeliver");
    await consumer.process([message(body([1, 2]))]);
    const again = message(body([1, 2]));
    await consumer.process([again]);
    expect(again.acked).toBe(true);
    expect((await repo.status(importId))!.doneRows).toBe(2);
  });

  it("stops the import when its user is removed mid-way: the remaining batches are refused, not written", async () => {
    const { owner, member, repo, consumer, importId, body } = await setup("Removed");
    await consumer.process([message(body([1, 2]))]);
    await env.AUTH_DB.prepare('DELETE FROM "member" WHERE "userId" = ? AND "organizationId" = ?').bind(member.userId, owner.organizationId).run();
    const second = message(body([3, 4]));
    await consumer.process([second]);
    expect(second.acked).toBe(true); // refused, not retried
    const status = (await repo.status(importId))!;
    expect(status).toMatchObject({ status: "refused", doneRows: 2 });
    expect(status.refusedReason).toContain("no longer a member");
  });

  it("drops messages whose envelope doesn't match the import, and malformed ones, without retrying", async () => {
    const { repo, consumer, importId, body } = await setup("Forged");
    const forged = message({ ...body([1]), envelope: { orgId: "someone-else", userId: "u", requestId: "r" } });
    const garbage = message({ hello: "world" });
    await consumer.process([forged, garbage]);
    expect(forged.acked && garbage.acked).toBe(true);
    expect(forged.retried || garbage.retried).toBe(false);
    expect((await repo.status(importId))!.doneRows).toBe(0);
  });

  it("retries a message when the database fails, so it can work next time (then the dead-letter queue)", async () => {
    const { consumer, body, repo } = await setup("Flaky");
    repo.applyRow = async () => {
      throw new Error("database unreachable");
    };
    const flaky = message(body([1]));
    await consumer.process([flaky]);
    expect(flaky.retried).toBe(true);
    expect(flaky.acked).toBe(false);
  });
});
