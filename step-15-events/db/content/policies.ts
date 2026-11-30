// The sales policies the search is built on (step 08), for two kinds of
// company. Each document is a short list of numbered rules, one passage per
// rule. The two sets agree on most things and differ where a real pair of
// distributors would: the "strict" company caps discounts lower, takes
// returns for a shorter time and gives shorter credit.
//
// `npm run embed -- --set standard|strict ...` loads one set for a company.

export interface PolicyDocument {
  documentId: string;
  title: string;
  text: string;
}

const standard: PolicyDocument[] = [
  {
    documentId: "discounts",
    title: "Discount policy",
    text: `Discount policy
1. Sales staff may give a customer up to 15% off the list price without asking anyone.
2. Discounts above 15% and up to 25% need written approval from a sales manager before the order is placed.
3. Orders of 100 units or more of one product get a 5% volume discount on that product, on top of any other discount.
4. Discounts never apply to bulk items marked "(bulk)", which are already priced at cost plus 8%.
5. A discount is shown on the invoice as its own line, never by lowering the unit price.`,
  },
  {
    documentId: "returns",
    title: "Returns policy",
    text: `Returns policy
1. Customers may return unopened goods within 30 days of delivery for a full refund.
2. Opened or damaged goods are taken back only if they arrived faulty, with a photo sent within 7 days of delivery.
3. Chilled and fresh items (juice, cold brew) can't be returned once delivered, but faulty ones are replaced free.
4. Refunds go back to the original payment method within 10 working days of the goods arriving at our warehouse.
5. The customer pays return shipping unless the goods were faulty or we sent the wrong item.`,
  },
  {
    documentId: "credit-terms",
    title: "Credit terms",
    text: `Credit terms
1. New customers pay upfront for their first three orders.
2. After three orders paid on time, a customer may buy on account with payment due 30 days after the invoice date.
3. The standard credit limit on an account is 5,000 US dollars of unpaid invoices.
4. Invoices more than 15 days overdue put the account on hold: no new orders ship until it is paid.
5. Late invoices are charged interest of 1.5% per month from the due date.`,
  },
];

const strict: PolicyDocument[] = [
  {
    documentId: "discounts",
    title: "Discount policy",
    text: `Discount policy
1. Sales staff may give a customer up to 10% off the list price without asking anyone.
2. Discounts above 10% and up to 20% need written approval from the finance director before the order is placed.
3. Orders of 200 units or more of one product get a 3% volume discount on that product, on top of any other discount.
4. Discounts never apply to bulk items marked "(bulk)" or to items already on promotion.
5. A discount is shown on the invoice as its own line, never by lowering the unit price.`,
  },
  {
    documentId: "returns",
    title: "Returns policy",
    text: `Returns policy
1. Customers may return unopened goods within 14 days of delivery for store credit; cash refunds need a manager's approval.
2. Opened or damaged goods are taken back only if they arrived faulty, with a photo sent within 48 hours of delivery.
3. Chilled and fresh items can't be returned once delivered; faulty ones are credited, not replaced.
4. A restocking fee of 10% applies to every return that wasn't our mistake.
5. The customer pays return shipping unless the goods were faulty or we sent the wrong item.`,
  },
  {
    documentId: "credit-terms",
    title: "Credit terms",
    text: `Credit terms
1. New customers pay upfront for their first six orders.
2. After six orders paid on time, a customer may buy on account with payment due 14 days after the invoice date.
3. The standard credit limit on an account is 2,000 US dollars of unpaid invoices.
4. Any overdue invoice puts the account on hold: no new orders ship until it is paid.
5. Late invoices are charged interest of 2% per month from the due date.`,
  },
];

export const POLICY_SETS: Record<string, PolicyDocument[]> = { standard, strict };

// What each sample product is, in a sentence, for find_products. Keyed by the
// product's name (the same in every company seeded from the demo).
export const PRODUCT_DESCRIPTIONS: Record<string, string> = {
  "Basmati Rice 5kg": "Long-grain aromatic rice in a large family bag, for curries, pilaf and everyday meals.",
  "Cold Brew Coffee 1L": "Ready-to-drink coffee steeped cold for a smooth taste; keep refrigerated and serve over ice.",
  "Dark Chocolate Bar 100g": "Rich 70% cocoa chocolate bar, a sweet treat or baking ingredient.",
  "Dish Soap 750ml": "Washing-up liquid that cuts grease on plates, pans and cutlery.",
  "Green Tea 20 bags": "Light caffeinated tea in individual bags for brewing a hot cup.",
  "Hand Soap 500ml": "Gentle liquid soap in a pump bottle for washing hands at the sink.",
  "Kettle Chips 150g": "Crunchy salted potato crisps cooked in small batches, a savoury snack.",
  "Laundry Pods 40ct": "Pre-measured detergent capsules for washing clothes in the machine.",
  "Olive Oil 1L": "Extra virgin olive oil for cooking, frying and salad dressings.",
  "Olive Oil 5L (bulk)": "Large tin of olive oil for restaurants and kitchens that cook in volume.",
  "Orange Juice 2L": "Chilled fresh-squeezed orange juice for breakfast; keep cold once opened.",
  "Paper Towels 6-roll": "Absorbent kitchen paper rolls for wiping spills and cleaning surfaces.",
  "Penne Pasta 500g": "Dried durum wheat pasta tubes that hold sauce well, for quick dinners.",
  "Rolled Oats 1kg": "Whole grain oat flakes for porridge, overnight oats and baking.",
  "Salted Pretzels 300g": "Baked twisted pretzels with coarse salt, a crunchy snack for sharing.",
  "Sparkling Water 12-pack": "Carbonated mineral water in cans, a fizzy drink without sugar.",
  "Toothpaste 120g": "Fluoride toothpaste for brushing teeth and protecting against cavities.",
  "Trail Mix 500g": "Mix of nuts, seeds and dried fruit, an energy snack for hiking and travel.",
};
