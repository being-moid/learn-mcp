import { inputRequired, type CallToolResult } from "@modelcontextprotocol/server";
import { z } from "zod";
import { defineTool, toolError } from "../tool-kit";

// Plans and upgrades (step 20). The server decides on every call whether the
// company's plan allows it (the tool kit's plan check); these two tools let
// people see where they stand and pay for more. Payment happens only on
// Stripe's own page, reached by a link outside the chat: no card details in a
// form, in a widget or in the conversation. Neither tool counts towards the
// plan, so a company over its limit can always look and upgrade.

const UPGRADE_STATE_TTL_MS = 30 * 60 * 1000;
const money = (n: number) => `$${n.toFixed(n % 1 ? 2 : 0)}`;
const count = (n: number) => n.toLocaleString("en-US");

const getMyPlanTool = defineTool({
  name: "get_my_plan",
  requires: "sales:read",
  title: "Show my plan and usage",
  description:
    "Show the user's company's Stockroom plan (Free, Pro or Team), this month's usage against its limits (tool calls, sales reports, imported rows), when it renews, and the other plans with their prices. " +
    "For an Owner or Admin it includes upgrade links that open Stripe's checkout in the browser. Use it when the user asks about their plan, limits, usage or billing, or after a call was refused for a plan limit. It only reads.",
  input: z.object({}),
  output: z.object({
    plan: z.object({ id: z.string(), name: z.string(), priceUsdMonthly: z.number() }),
    status: z.string(),
    renewsOn: z.string().nullable(),
    period: z.string(),
    usage: z.array(z.object({ meter: z.string(), label: z.string(), used: z.number(), limit: z.number() })),
    plans: z.array(z.object({ id: z.string(), name: z.string(), priceUsdMonthly: z.number(), limits: z.record(z.string(), z.number()), upgradeUrl: z.string().nullable() })),
    canManage: z.boolean(),
    billingConfigured: z.boolean(),
  }),
  hints: { readOnly: true, destructive: false, idempotent: true },
  widget: "plan-usage",
  run: async (_args, _ctx, { billing }) => {
    const p = await billing.myPlan();
    const price = (dollars: number) => (dollars ? `${money(dollars)}/month` : "free");
    const lines = [
      `Plan: ${p.plan.name} (${price(p.plan.priceUsdMonthly)})${p.status === "past_due" ? ", payment past due: Stripe is retrying" : ""}${p.renewsOn ? `, renews ${p.renewsOn.slice(0, 10)}` : ""}.`,
      `Usage in ${p.period}: ${p.usage.map((u) => `${u.label} ${count(u.used)} of ${count(u.limit)}`).join("; ")}.`,
      ...p.plans
        .filter((x) => x.id !== p.plan.id)
        .map(
          (x) =>
            `${x.name}: ${price(x.priceUsdMonthly)}, ${count(x.limits.tool_calls)} tool calls, ${x.limits.reports} reports, ${count(x.limits.import_rows)} imported rows a month.` +
            (x.upgradeUrl ? ` Upgrade: ${x.upgradeUrl}` : ""),
        ),
      !p.canManage
        ? "Only an Owner or Admin can change the plan."
        : !p.billingConfigured
          ? "Billing isn't set up on this server yet, so plans can't be changed."
          : "Upgrade links open Stripe's checkout in the browser and work for 30 minutes.",
    ];
    return { content: [{ type: "text", text: lines.join("\n") }], structuredContent: p as unknown as Record<string, unknown> };
  },
});

const upgradePlanTool = defineTool({
  name: "upgrade_plan",
  requires: "sales:read",
  title: "Upgrade the plan",
  description:
    "Start upgrading the user's company to the Pro or Team plan. It opens Stripe's secure checkout page (in the browser, outside the chat) where the user pays; the plan changes only once Stripe confirms the payment. " +
    "Only an Owner or Admin can upgrade. Never ask the user for card details: payment happens only on Stripe's page. Use it when the user asks to upgrade, or agrees to after a plan limit. Show get_my_plan for prices first if they haven't seen them.",
  input: z.object({ plan: z.enum(["pro", "team"]).describe("The plan to move to: pro or team.") }),
  // No output schema: the first answer may be a request to open the checkout page (input_required).
  hints: { readOnly: false, destructive: false, idempotent: false, openWorld: true },
  run: async ({ plan }, ctx, { billing, confirmations, tenant }) => {
    const expected = { o: tenant.orgId, u: tenant.userId, t: "upgrade_plan", h: plan };

    // The retry after the URL elicitation: the user opened (or declined) the checkout.
    const state = ctx.mcpReq.requestState<string>();
    if (typeof state === "string") {
      const check = await confirmations.verify(state, expected);
      if (!check.ok) return toolError(`${check.reason} Nothing was changed.`);
      const answer = ctx.mcpReq.inputResponses?.checkout as { action?: string } | undefined;
      const { plan: now } = await billing.current();
      if (now.id === plan) return { content: [{ type: "text", text: `Done: your company is on ${now.name} now.` }] };
      if (answer?.action !== "accept") return { content: [{ type: "text", text: "Not upgraded: the checkout page wasn't opened. Nothing was changed." }] };
      return {
        content: [{ type: "text", text: "Stripe's checkout is open in the browser. The plan changes as soon as Stripe confirms the payment (usually within seconds); get_my_plan will show it." }],
      };
    }

    const session = await billing.startCheckout(plan);
    const price = money(session.plan.priceUsdCents / 100);
    const envelope = (ctx.mcpReq.envelope ?? {}) as Record<string, unknown>;
    const caps = envelope["io.modelcontextprotocol/clientCapabilities"] as { elicitation?: { url?: unknown } } | undefined;
    if (caps?.elicitation?.url) {
      // URL mode: the client opens Stripe's page itself. The sealed state ties
      // the retry to this company, person and plan.
      const result = inputRequired({
        inputRequests: {
          checkout: inputRequired.elicitUrl({
            message: `Upgrade to ${session.plan.name} for ${price} a month on Stripe's secure checkout page. Card details go to Stripe only, never through this chat.`,
            url: session.url,
          }),
        },
        requestState: await confirmations.seal({ ...expected, p: session.sessionId, e: Date.now() + UPGRADE_STATE_TTL_MS }),
      });
      return result as unknown as CallToolResult;
    }
    // The fallback: the plain link, to open in the browser.
    return {
      content: [
        {
          type: "text",
          text:
            `To upgrade to ${session.plan.name} (${price} a month), open Stripe's secure checkout in the browser: ${session.url}\n` +
            "Card details go to Stripe only, never through this chat. The plan changes as soon as Stripe confirms the payment; get_my_plan will show it.",
        },
      ],
      structuredContent: { plan, checkoutUrl: session.url },
    };
  },
});

export const billingTools = [getMyPlanTool, upgradePlanTool];
