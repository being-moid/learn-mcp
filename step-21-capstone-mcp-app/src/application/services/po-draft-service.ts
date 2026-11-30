import { can, type Membership } from "../../domain/entities/membership";
import { ForbiddenError, GuardrailError } from "../../domain/errors";
import type { Draft } from "../../domain/drafts";
import type { UserStateStore } from "../../domain/ports/state/user-state";
import type { InventoryService, PoView } from "./inventory-service";

// The purchase-order draft (step 21's first extra): staff add products over
// several messages ("6 olive oil... and 2 rice... make the oil 12"), then
// submit it as one purchase order. It lives in the user's own UserState
// Durable Object (org:<orgId>:user:<userId>), which handles one request at a
// time, so quick successive additions never overwrite each other, and the
// draft follows the user across chats and clients. Products are checked
// against the company's catalogue as they're added.

export class PoDraftService {
  constructor(
    private readonly state: UserStateStore,
    private readonly inventory: InventoryService,
    private readonly caller: Membership,
  ) {}

  private need(): void {
    if (!can(this.caller, "purchasing:create")) throw new ForbiddenError("purchasing:create");
  }

  async view(): Promise<Draft> {
    this.need();
    return this.state.draft();
  }

  /** Adds a product (its quantity adds up if it's already there); the supplier defaults to the first product's preferred one. */
  async add(sku: string, quantity: number, supplier?: string): Promise<Draft> {
    this.need();
    const product = await this.inventory.product(sku); // throws NotFound for another company's or a made-up SKU
    const current = await this.state.draft();
    const chosen = supplier ?? (current.supplier ? undefined : (product.supplier ?? undefined));
    try {
      return await this.state.addToDraft({ sku: product.sku, quantity }, chosen);
    } catch (err) {
      if (err instanceof RangeError) throw new GuardrailError(err.message);
      throw err;
    }
  }

  async setQuantity(sku: string, quantity: number): Promise<Draft> {
    this.need();
    try {
      return await this.state.setLine(sku, quantity);
    } catch (err) {
      if (err instanceof RangeError) throw new GuardrailError(err.message);
      throw err;
    }
  }

  async clear(): Promise<void> {
    this.need();
    await this.state.clearDraft();
  }

  /** Submits the draft as a purchase order (for a manager's approval) and clears it. */
  async submit(today: string, note?: string): Promise<PoView> {
    this.need();
    const draft = await this.state.draft();
    if (draft.lines.length === 0) throw new GuardrailError("The draft is empty: add products with add_to_po_draft first.");
    if (!draft.supplier) throw new GuardrailError("The draft has no supplier yet: add a product with supplier set, or name one.");
    const po = await this.inventory.createPurchaseOrder({ supplier: draft.supplier, lines: draft.lines, note }, today);
    await this.state.clearDraft();
    return po;
  }
}
