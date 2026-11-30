import { DurableObject } from "cloudflare:workers";
import { DRAFT_LIMITS, DRAFT_TTL_MS, EMPTY_DRAFT, RATE_LIMIT, READ_RATE_LIMIT, type Draft, type DraftLine, type RateDecision, type RateKind } from "../../domain/drafts";

// UserState (step 11, reused for step 21's purchase-order draft): one Durable Object per signed-in user in each company,
// named org:<orgId>:user:<userId> by tenantObjectName from the verified
// token (state.ts), never from tool input. It holds two small things that
// must be exactly right however many requests arrive at once:
//
//   - a purchase-order draft, built over several messages;
//   - a rate limit: at most 20 write-tool calls a minute.
//
// Every request for one name reaches this one object, and it handles them
// one at a time, so two calls can't both read the same count and both pass.
// The /mcp handler stays stateless: it's this object, not an MCP session,
// that remembers. (The deprecated McpAgent kept one Durable Object per MCP
// session; here the state belongs to the user, whichever client or session
// they use.)
//
// Storage is the object's own SQLite-backed key-value store. When nothing
// calls it, the object is evicted from memory; its storage stays, and an
// alarm wakes it to clear a draft left untouched for 24 hours.

const DRAFT = "draft";
const CALLS = "calls"; // timestamps (ms) of recent write calls
const READS = "reads"; // timestamps (ms) of recent read calls (step 16)

export class UserState extends DurableObject {
  async draft(): Promise<Draft> {
    return (await this.ctx.storage.get<Draft>(DRAFT)) ?? EMPTY_DRAFT;
  }

  async addToDraft(line: DraftLine, supplier?: string): Promise<Draft> {
    const current = await this.draft();
    const lines = [...current.lines];
    const existing = lines.find((l) => l.sku.toLowerCase() === line.sku.toLowerCase());
    if (existing) existing.quantity = Math.min(existing.quantity + line.quantity, DRAFT_LIMITS.quantity);
    else {
      if (lines.length >= DRAFT_LIMITS.lines) throw new RangeError(`The draft already has ${DRAFT_LIMITS.lines} lines, the most an order can have.`);
      lines.push({ sku: line.sku.toUpperCase(), quantity: Math.min(line.quantity, DRAFT_LIMITS.quantity) });
    }
    const draft: Draft = { supplier: supplier ?? current.supplier, lines, updatedAt: new Date().toISOString() };
    await this.ctx.storage.put(DRAFT, draft);
    // Every change pushes the clean-up back to 24 hours from now.
    await this.ctx.storage.setAlarm(Date.now() + DRAFT_TTL_MS);
    return draft;
  }

  async setLine(sku: string, quantity: number): Promise<Draft> {
    const current = await this.draft();
    const lines = current.lines.map((l) => (l.sku.toLowerCase() === sku.toLowerCase() ? { ...l, quantity: Math.min(quantity, DRAFT_LIMITS.quantity) } : l)).filter((l) => l.quantity > 0);
    if (!current.lines.some((l) => l.sku.toLowerCase() === sku.toLowerCase())) throw new RangeError(`${sku} isn't on the draft.`);
    const draft: Draft = { ...current, lines, updatedAt: new Date().toISOString() };
    await this.ctx.storage.put(DRAFT, draft);
    await this.ctx.storage.setAlarm(Date.now() + DRAFT_TTL_MS);
    return draft;
  }

  async clearDraft(): Promise<void> {
    await this.ctx.storage.delete(DRAFT);
    await this.ctx.storage.deleteAlarm();
  }

  /**
   * A sliding window per kind: write-tool calls (20 a minute) and, from step
   * 16, read-tool calls (120 a minute) are counted separately.
   */
  async takeRateToken(kind: RateKind = "write"): Promise<RateDecision> {
    const limit = kind === "write" ? RATE_LIMIT : READ_RATE_LIMIT;
    const key = kind === "write" ? CALLS : READS;
    const now = Date.now();
    const recent = ((await this.ctx.storage.get<number[]>(key)) ?? []).filter((t) => t > now - limit.windowMs);
    if (recent.length >= limit.calls) {
      return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil((recent[0] + limit.windowMs - now) / 1000)) };
    }
    recent.push(now);
    await this.ctx.storage.put(key, recent);
    return { allowed: true };
  }

  async alarm(): Promise<void> {
    const draft = await this.draft();
    if (draft.updatedAt && Date.now() - Date.parse(draft.updatedAt) >= DRAFT_TTL_MS - 1000) await this.ctx.storage.delete(DRAFT);
  }
}
