import { DurableObject } from "cloudflare:workers";
import { METERS, type Meter } from "../../domain/billing";
import type { MeterDecision } from "../../domain/ports/billing/billing";

// CompanyMeter (step 20): one Durable Object per company, named org:<orgId>
// (companyObjectName) from the verified company, never from tool input. It
// counts the company's usage per month: tool calls, reports and imported
// rows. Every request for one name reaches this one object, which handles
// them one at a time, so twenty calls at once can't all read "999 used" and
// all pass a limit of 1,000.
//
// It holds counts only. The plan (and so the limit) comes with each call
// from Neon, the source of truth, so a plan change applies on the next call
// without telling the object anything. Old months are deleted as new ones
// start.

export class CompanyMeter extends DurableObject {
  private key(period: string, meter: Meter) {
    return `${period}:${meter}`;
  }

  async take(meter: Meter, amount: number, limit: number, period: string): Promise<MeterDecision> {
    const key = this.key(period, meter);
    const used = (await this.ctx.storage.get<number>(key)) ?? 0;
    if (used + amount > limit) return { allowed: false, used, limit };
    await this.ctx.storage.put(key, used + amount);
    await this.forgetOldPeriods(period);
    return { allowed: true, used: used + amount, limit };
  }

  async usage(period: string): Promise<Record<Meter, number>> {
    const counts = await this.ctx.storage.get<number>(METERS.map((m) => this.key(period, m)));
    return Object.fromEntries(METERS.map((m) => [m, counts.get(this.key(period, m)) ?? 0])) as Record<Meter, number>;
  }

  private async forgetOldPeriods(current: string) {
    const all = await this.ctx.storage.list<number>();
    const old = [...all.keys()].filter((k) => k.slice(0, 7) < current);
    if (old.length) await this.ctx.storage.delete(old);
  }
}
