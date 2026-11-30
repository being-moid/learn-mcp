import { can, type Membership } from "../../domain/entities/membership";
import type { CreatedOrder } from "../../domain/sales";
import { ForbiddenError, GuardrailError, NotFoundError } from "../../domain/errors";
import { DRAFT_LIMITS, type Draft } from "../../domain/drafts";
import type { UserStateStore } from "../../domain/ports/state/user-state";
import type { SalesService } from "./sales-service";

// A draft order built over several calls (step 11). The draft lives in the
// caller's own UserState object; names are checked against the company's
// catalogue as they're added, so the draft only ever holds real customers
// and products, spelled as the catalogue spells them. submit_draft records
// it through the same createOrder as create_order (one Neon transaction),
// and clears the draft only after the order is saved.

export class DraftService {
  constructor(
    private readonly state: UserStateStore,
    private readonly sales: SalesService,
    private readonly caller: Membership,
  ) {}

  async add(product: string, quantity: number, customer?: string): Promise<Draft> {
    this.require();
    const catalog = await this.sales.catalog();
    const match = (names: string[], wanted: string) => names.find((n) => n.toLowerCase() === wanted.trim().toLowerCase());
    const productName = match(catalog.products.map((p) => p.name), product);
    if (!productName) throw new NotFoundError(`No product named "${product}" in your company. Check the spelling, or ask find_products or answer_business_question (top_products).`);
    let customerName: string | undefined;
    if (customer !== undefined) {
      customerName = match(catalog.customers, customer);
      if (!customerName) throw new NotFoundError(`No customer named "${customer}" in your company. Check the spelling, or ask answer_business_question (best_customers).`);
    }
    if (quantity < 1 || quantity > DRAFT_LIMITS.quantity) throw new GuardrailError(`Quantity must be 1 to ${DRAFT_LIMITS.quantity}.`);
    try {
      return await this.state.addToDraft({ product: productName, quantity }, customerName);
    } catch (err) {
      if (err instanceof RangeError || (err instanceof Error && /most an order can have/.test(err.message))) throw new GuardrailError(err.message);
      throw err;
    }
  }

  async view(): Promise<Draft> {
    this.require();
    return this.state.draft();
  }

  async clear(): Promise<void> {
    this.require();
    await this.state.clearDraft();
  }

  async submit(orderDate?: string): Promise<CreatedOrder> {
    this.require();
    const draft = await this.state.draft();
    if (draft.lines.length === 0) throw new GuardrailError("The draft is empty. Add products with add_to_draft first.");
    if (!draft.customer) throw new GuardrailError("The draft has no customer. Call add_to_draft with the customer's name.");
    const created = await this.sales.createOrder({ customer: draft.customer, lines: draft.lines, orderDate });
    // Only now: if recording had failed, the draft would still be there to fix and retry.
    await this.state.clearDraft();
    return created;
  }

  private require(): void {
    if (!can(this.caller, "sales:write")) throw new ForbiddenError("sales:write");
  }
}
