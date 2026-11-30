import type { Citation, PolicyPassage, ProductMatch } from "../../retrieval";

/** One company's policy passages and product descriptions (built for that company only). */
export interface PolicyRepository {
  /** The `limit` passages nearest the embedding, nearest first, with their similarity. */
  nearestPassages(embedding: number[], limit: number): Promise<Citation[]>;
  /** The `limit` products whose descriptions are nearest the embedding. */
  nearestProducts(embedding: number[], limit: number): Promise<ProductMatch[]>;
  /**
   * Replaces a document and all its passages in one transaction (a new
   * document starts at version 1). Returns the version stored.
   */
  replaceDocument(
    document: { documentId: string; title: string },
    passages: Array<PolicyPassage & { embedding: number[] }>,
    userId: string,
  ): Promise<number>;
}
