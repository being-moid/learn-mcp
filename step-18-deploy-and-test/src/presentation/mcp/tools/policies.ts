import { z } from "zod";
import { DOCUMENT_LIMITS } from "../../../domain/retrieval";
import { defineTool } from "../tool-kit";

// Search by meaning (step 08). Both searches run for the signed-in user's
// company only, inside its database under row-level security: neither takes
// a company, and neither can return another company's passage or product.

const READ_ONLY = { readOnly: true, destructive: false, idempotent: true } as const;
const citation = z.object({ document: z.string(), title: z.string(), line: z.number(), content: z.string(), similarity: z.number() });

const searchSalesPolicyTool = defineTool({
  name: "search_sales_policy",
  requires: "sales:read",
  title: "Search the sales policies",
  description:
    "Search the user's company's own sales policies (discounts, returns, credit terms) by meaning, for a question in the user's own words. " +
    "It returns up to three rules, each with its document, line and similarity. Answer only from those rules and cite each one you use as (document, line). " +
    "If it returns abstained: true, the policies don't cover the question: say so plainly and don't guess or use general knowledge. " +
    "Each company has its own policies, so never assume another company's rule applies.",
  input: z.object({
    question: z.string().trim().min(3).max(500).describe('The policy question, in the user\'s words, e.g. "how much discount can I give without asking?".'),
  }),
  output: z.object({ abstained: z.boolean(), passages: z.array(citation), bestSimilarity: z.number().nullable().optional() }),
  hints: READ_ONLY,
  onFailure: "Tell the user the policies can't be searched right now, and don't answer the policy question from memory.",
  // Policy text is written by the company's admins.
  records: true,
  run: async ({ question }, _ctx, { policies }) => {
    const result = await policies.searchPolicies(question);
    const text = result.abstained
      ? "abstained: the company's policies don't cover this. Tell the user the policies don't say, rather than guessing."
      : `${result.passages.length} rule(s) found. Answer from these and cite them as (document, line):\n` +
        result.passages.map((p) => `- (${p.document}, line ${p.line}) ${p.content} [similarity ${p.similarity}]`).join("\n");
    return { content: [{ type: "text", text }], structuredContent: result };
  },
});

const findProductsTool = defineTool({
  name: "find_products",
  requires: "sales:read",
  title: "Find products by meaning",
  description:
    'Find the user\'s company\'s products whose descriptions match what the user is looking for, even in different words ("something to clean greasy pans", "a healthy breakfast"). ' +
    "Returns name, category, description, list price and similarity, best first; an empty list means nothing in the catalogue fits. Mention the description you based a suggestion on. " +
    "For exact product names or codes, list_orders and answer_business_question are better.",
  input: z.object({
    query: z.string().trim().min(2).max(300).describe("What the user wants, in their words."),
    limit: z.number().int().min(1).max(10).default(5).describe("How many products at most, 1 to 10. Defaults to 5."),
  }),
  output: z.object({
    products: z.array(z.object({ product: z.string(), category: z.string(), description: z.string(), listPrice: z.number(), similarity: z.number() })),
  }),
  hints: READ_ONLY,
  onFailure: "Tell the user the product search isn't available right now.",
  run: async ({ query, limit }, _ctx, { policies }) => {
    const products = await policies.findProducts(query, limit);
    const text = products.length
      ? products.map((p) => `- ${p.product} (${p.category}, ${p.listPrice.toFixed(2)}): ${p.description} [similarity ${p.similarity}]`).join("\n")
      : "No product in the catalogue matches that. Say so, and offer to look by another description.";
    return { content: [{ type: "text", text }], structuredContent: { products } };
  },
});

const addPolicyDocumentTool = defineTool({
  name: "add_policy_document",
  requires: "policies:manage",
  title: "Add or replace a policy document",
  description:
    "Add a sales policy document for the user's company, or replace the one with the same document_id (Owners and Admins only). " +
    'Write each rule on its own line starting with its number ("1. ...", "2. ..."); each rule becomes one searchable passage, cited by that number. ' +
    `Up to ${DOCUMENT_LIMITS.rules} rules and ${DOCUMENT_LIMITS.characters.toLocaleString("en-US")} characters. Replacing a document removes its old rules, so confirm with the user first.`,
  input: z.object({
    document_id: z.string().trim().regex(/^[a-z0-9-]{1,40}$/, 'Lowercase letters, digits and hyphens, e.g. "returns" or "delivery-terms".').describe("Short name of the document; an existing name replaces that document."),
    title: z.string().trim().min(1).max(100).describe('The document\'s title, e.g. "Delivery terms".'),
    text: z.string().max(DOCUMENT_LIMITS.characters + 1000).describe("The document, one numbered rule per line."),
  }),
  output: z.object({ documentId: z.string(), version: z.number(), passages: z.number() }),
  // Replacing a document overwrites its previous rules: destructive.
  hints: { readOnly: false, destructive: true, idempotent: false },
  confirm: async ({ document_id, title }) => ({
    summary: `This saves "${title}" as the company's ${document_id} policy, replacing any previous version of it and its rules.`,
    phrase: document_id,
  }),
  onFailure: "Tell the user the document was not saved; the previous version, if any, is unchanged.",
  run: async ({ document_id, title, text }, _ctx, { policies }) => {
    const { version, passages } = await policies.addDocument(document_id, title, text);
    return {
      content: [{ type: "text", text: `Saved "${title}" (${document_id}) as version ${version}: ${passages} rule(s), each searchable and cited by its number.` }],
      structuredContent: { documentId: document_id, version, passages },
    };
  },
});

export const policyTools = [searchSalesPolicyTool, findProductsTool, addPolicyDocumentTool];
