import { env } from "cloudflare:workers";
import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { tenantObjectName } from "../../../../src/domain/tenant";
import { userStateFor } from "../../../../src/infrastructure/state/state";
import { callConfirmed, callTool } from "../../helpers/mcp";
import { createAccount, issueAccessToken, registerClient } from "../../helpers/oauth";

// The draft order and the rate limit (step 11), with the real UserState
// Durable Object in the test runtime and the business database stood in.

async function freshToken(name: string) {
  const account = await createAccount(name);
  return { account, token: await issueAccessToken(account, await registerClient()) };
}

describe("draft order", () => {
  it("is built over several calls, adds up repeats, and is cleared once submitted", async () => {
    const { token } = await freshToken("Drafter");
    await callTool("add_to_draft", { product: "olive oil 1l", quantity: 2, customer: "corner market" }, token);
    await callTool("add_to_draft", { product: "Kettle Chips 150g", quantity: 5 }, token);
    const again = await callTool("add_to_draft", { product: "Olive Oil 1L", quantity: 1 }, token);
    expect(again.structuredContent).toMatchObject({
      customer: "Corner Market", // spelled as the catalogue spells it
      lines: [{ product: "Olive Oil 1L", quantity: 3 }, { product: "Kettle Chips 150g", quantity: 5 }],
    });
    expect((await callTool("view_draft", {}, token)).content[0].text).toContain("3 x Olive Oil 1L");

    const submitted = await callTool("submit_draft", {}, token);
    expect(submitted.isError).toBeFalsy();
    expect(submitted.structuredContent.customer).toBe("Corner Market");
    expect((await callTool("view_draft", {}, token)).structuredContent.lines).toEqual([]);
  });

  it("refuses unknown names, and an empty draft or one with no customer", async () => {
    const { token } = await freshToken("Careful");
    expect((await callTool("add_to_draft", { product: "Moon Rock", quantity: 1 }, token)).content[0].text).toContain('No product named "Moon Rock"');
    expect((await callTool("submit_draft", {}, token)).content[0].text).toContain("The draft is empty");
    await callTool("add_to_draft", { product: "Olive Oil 1L", quantity: 1 }, token);
    expect((await callTool("submit_draft", {}, token)).content[0].text).toContain("has no customer");
    expect((await callConfirmed("clear_draft", {}, token)).structuredContent).toEqual({ cleared: true });
    expect((await callTool("view_draft", {}, token)).structuredContent.lines).toEqual([]);
  });

  it("is per company: the same user ID in two companies gets two objects", async () => {
    const one = { orgId: "org-one", userId: "same-user" };
    const two = { orgId: "org-two", userId: "same-user" };
    expect(tenantObjectName(one)).not.toBe(tenantObjectName(two));
    await userStateFor(env.USER_STATE, one).addToDraft({ product: "Olive Oil 1L", quantity: 4 }, "Corner Market");
    expect((await userStateFor(env.USER_STATE, two).draft()).lines).toEqual([]);
    expect((await userStateFor(env.USER_STATE, one).draft()).lines).toEqual([{ product: "Olive Oil 1L", quantity: 4 }]);
  });

  it("an alarm clears a draft left untouched for a day, and leaves a fresh one", async () => {
    const tenant = { orgId: "org-alarm", userId: "user-alarm" };
    const stub = env.USER_STATE.get(env.USER_STATE.idFromName(tenantObjectName(tenant)));
    await userStateFor(env.USER_STATE, tenant).addToDraft({ product: "Olive Oil 1L", quantity: 1 }, "Corner Market");
    expect(await runDurableObjectAlarm(stub)).toBe(true); // it ran early: the draft is fresh, so it stays
    expect((await userStateFor(env.USER_STATE, tenant).draft()).lines).toHaveLength(1);

    await userStateFor(env.USER_STATE, tenant).addToDraft({ product: "Olive Oil 1L", quantity: 1 });
    await runInDurableObject(stub, async (_instance, state) => {
      const draft = (await state.storage.get<{ updatedAt: string }>("draft"))!;
      await state.storage.put("draft", { ...draft, updatedAt: new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString() });
    });
    await runDurableObjectAlarm(stub);
    expect((await userStateFor(env.USER_STATE, tenant).draft()).lines).toEqual([]);
  });
});

describe("per-user rate limit", () => {
  it("allows 20 write calls a minute, then refuses with when to try again; reads aren't counted", async () => {
    const { token } = await freshToken("Busy");
    for (let i = 0; i < 20; i++) {
      expect((await callTool("add_to_draft", { product: "Olive Oil 1L", quantity: 1 }, token)).isError, `call ${i + 1}`).toBeFalsy();
    }
    const refused = await callTool("add_to_draft", { product: "Olive Oil 1L", quantity: 1 }, token);
    expect(refused.isError).toBe(true);
    expect(refused.content[0].text).toMatch(/at most 20 write actions a minute per user\. Wait \d+ second/);
    // Nothing was changed by the refused call, and reads still work.
    expect((await callTool("view_draft", {}, token)).structuredContent.lines).toEqual([{ product: "Olive Oil 1L", quantity: 20 }]);
    // Another user isn't affected.
    const other = await freshToken("Calm");
    expect((await callTool("add_to_draft", { product: "Olive Oil 1L", quantity: 1 }, other.token)).isError).toBeFalsy();
  });
});
