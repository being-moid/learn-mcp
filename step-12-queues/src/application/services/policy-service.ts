import { can, type Membership } from "../../domain/entities/membership";
import { ForbiddenError, GuardrailError } from "../../domain/errors";
import type { PolicyRepository } from "../../domain/ports/persistence/policy-repository";
import { splitIntoPassages, thresholdsFor, type Embedder, type PolicySearchResult, type ProductMatch } from "../../domain/retrieval";

// Search by meaning over the caller's company's policies and products, and
// adding policy documents. The repository is built for the caller's company,
// so the search can't reach another company's passages; the threshold decides
// when to abstain.

const TOP = 3;

export class PolicyService {
  constructor(
    private readonly repository: PolicyRepository,
    private readonly embedder: Embedder,
    private readonly caller: Membership,
  ) {}

  /** Up to three cited passages, or an abstention when none is close enough. */
  async searchPolicies(question: string): Promise<PolicySearchResult> {
    this.require("sales:read");
    const [embedding] = await this.embedder.embed([question]);
    const nearest = await this.repository.nearestPassages(embedding, TOP);
    const { policy } = thresholdsFor(this.embedder.model);
    const passages = nearest.filter((p) => p.similarity >= policy);
    if (passages.length === 0) return { abstained: true, passages: [], bestSimilarity: nearest[0]?.similarity ?? null };
    return { abstained: false, passages };
  }

  /** Products whose descriptions mean what the query asks for. */
  async findProducts(query: string, limit: number): Promise<ProductMatch[]> {
    this.require("sales:read");
    const [embedding] = await this.embedder.embed([query]);
    const { product } = thresholdsFor(this.embedder.model);
    return (await this.repository.nearestProducts(embedding, limit)).filter((p) => p.similarity >= product);
  }

  /** Splits, embeds and stores a document, replacing its previous version (admins: policies:manage). */
  async addDocument(documentId: string, title: string, text: string): Promise<{ version: number; passages: number }> {
    this.require("policies:manage");
    let passages;
    try {
      passages = splitIntoPassages(text);
    } catch (err) {
      if (err instanceof RangeError) throw new GuardrailError(err.message);
      throw err;
    }
    const embeddings = await this.embedder.embed(passages.map((p) => p.content));
    const version = await this.repository.replaceDocument(
      { documentId, title },
      passages.map((p, i) => ({ ...p, embedding: embeddings[i] })),
      this.caller.userId,
    );
    return { version, passages: passages.length };
  }

  private require(permission: "sales:read" | "policies:manage"): void {
    if (!can(this.caller, permission)) throw new ForbiddenError(permission);
  }
}
