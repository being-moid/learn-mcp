import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { runSalesReport, type StepRunner } from "../../../../src/application/services/sales-report-job";
import { summarize, totalsOf } from "../../../../src/domain/reports";
import { D1MembershipReader } from "../../../../src/infrastructure/persistence/d1/d1-membership-reader";
import { MemoryReportRepository } from "../../../../src/infrastructure/persistence/memory/memory-report-repository";
import { callConfirmed, callTool } from "../../helpers/mcp";
import { addMember, createAccount, issueAccessToken, registerClient } from "../../helpers/oauth";

// Sales reports (step 13). First end to end: the tools start the real
// Workflow in the test runtime, it runs its steps against the in-memory
// stand-in, waits, and publishes once approved. Then the job driven with a
// hand-made step runner, to control exactly when approval arrives.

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

describe("sales report Workflow, end to end", () => {
  it("builds the report, waits for an admin, and publishes on approval", async () => {
    const a = await company("Reporter");
    const started = await callTool("start_sales_report", { year: 2026 }, a.memberToken);
    const reportId = started.structuredContent.reportId;
    expect(reportId).toMatch(/^rep_[a-z0-9]{20}$/);

    const built = await until(() => callTool("get_report_status", { report_id: reportId }, a.memberToken), (r) => r.structuredContent?.status === "awaiting_approval");
    expect(built.structuredContent.summary).toMatchObject({ year: 2026, orders: 4, revenue: 102.44 });
    expect(built.structuredContent.summary.byMonth.map((m: { month: string }) => m.month)).toEqual(["2026-01", "2026-02", "2026-03"]);
    expect(built.structuredContent.summary.topCustomers[0]).toEqual({ customer: "Corner Market", revenue: 63.47 });

    const memberTries = await callTool("approve_report", { report_id: reportId }, a.memberToken);
    expect(memberTries.content[0].text).toContain("Only an Owner or Admin");
    expect((await callTool("approve_report", { report_id: reportId }, a.ownerToken)).isError).toBeFalsy();

    const published = await until(() => callTool("get_report_status", { report_id: reportId }, a.memberToken), (r) => r.structuredContent?.status === "published");
    expect(published.structuredContent).toMatchObject({ status: "published", approvedBy: a.owner.userId });
  }, 60_000);

  it("another company can't see or approve the run", async () => {
    const a = await company("Owner Co");
    const b = await company("Other Co");
    const { reportId } = (await callTool("start_sales_report", { year: 2026 }, a.ownerToken)).structuredContent;
    expect((await callTool("get_report_status", { report_id: reportId }, b.ownerToken)).content[0].text).toContain("No report");
    expect((await callTool("approve_report", { report_id: reportId }, b.ownerToken)).content[0].text).toContain("No report");
  }, 30_000);
});

describe("the report job, step by step", () => {
  function steps(approval: () => Promise<{ payload: unknown }>) {
    const ran: string[] = [];
    const runner: StepRunner = {
      do: async (name, run) => {
        ran.push(name);
        return run();
      },
      waitForEvent: async () => (await approval()) as { payload: never },
    };
    return { runner, ran };
  }

  async function setup(name: string) {
    const a = await company(name);
    const reports = new MemoryReportRepository(a.owner.organizationId);
    const deps = { repositoryFor: async () => reports, memberships: new D1MembershipReader(env.AUTH_DB) };
    const params = { envelope: { orgId: a.owner.organizationId, userId: a.member.userId, requestId: "req" }, reportId: `rep_${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}`, year: 2026, from: "2026-01-01", to: "2027-01-01" };
    return { a, reports, deps, params };
  }

  it("names every step, reads in pages and publishes for an admin approver", async () => {
    const { a, reports, deps, params } = await setup("Steps");
    const { runner, ran } = steps(async () => ({ payload: { approverId: a.owner.userId } }));
    expect(await runSalesReport(params, runner, deps)).toBe("published");
    expect(ran).toEqual(["record the report", "read orders page 1", "read orders page 2", "compute totals", "save report", "publish"]);
    expect((await reports.find(params.reportId))!.status).toBe("published");
  });

  it("doesn't publish if the approver was demoted between approving and publishing", async () => {
    const { a, reports, deps, params } = await setup("Demoted");
    // Make the member an admin, let them approve, then demote them before the publish step runs.
    const roles = (await callTool("list_roles", {}, a.ownerToken)).structuredContent.roles;
    const role = (b: string) => roles.find((r: { builtin: string }) => r.builtin === b).id;
    await callConfirmed("assign_member_role", { email: a.member.email, roleId: role("admin") }, a.ownerToken);
    const { runner } = steps(async () => {
      await callConfirmed("assign_member_role", { email: a.member.email, roleId: role("member") }, a.ownerToken);
      return { payload: { approverId: a.member.userId } };
    });
    expect(await runSalesReport(params, runner, deps)).toBe("refused");
    const report = (await reports.find(params.reportId))!;
    expect(report.status).toBe("refused");
    expect(report.refusedReason).toContain("no longer an admin");
  });

  it("refuses the report when nobody approves it in time", async () => {
    const { reports, deps, params } = await setup("Timeout");
    const { runner } = steps(async () => {
      throw new Error("timed out");
    });
    expect(await runSalesReport(params, runner, deps)).toBe("refused");
    expect((await reports.find(params.reportId))!.refusedReason).toContain("within 7 days");
  });

  it("totals are the same however the pages fall: a retried page can't change the report", () => {
    const lines = [
      { orderId: 1, orderDate: "2026-01-02", customer: "A", product: "P", revenue: 10 },
      { orderId: 1, orderDate: "2026-01-02", customer: "A", product: "Q", revenue: 5 },
      { orderId: 2, orderDate: "2026-02-02", customer: "B", product: "P", revenue: 7.5 },
    ];
    const once = summarize(2026, [totalsOf(lines)]);
    const split = summarize(2026, [totalsOf(lines.slice(0, 2)), totalsOf(lines.slice(2))]);
    expect(split).toEqual(once);
    expect(once).toMatchObject({ orders: 2, revenue: 22.5 });
  });
});
