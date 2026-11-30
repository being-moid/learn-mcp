import type { PolicyRepository } from "../../../domain/ports/persistence/policy-repository";
import type { Citation, PolicyPassage, ProductMatch } from "../../../domain/retrieval";

// Stands in for policy_passages in the Workers-runtime tests and the CI run
// of the question set (DATABASE_FOR_TESTS=memory). It ranks exactly as the
// SQL does (cosine distance, nearest first, top `limit`), keyed by company,
// so a test can show one company's search never returns another's passage.
// Test-only: it keeps rows in memory; the Worker's live in Neon.

interface StoredPassage extends PolicyPassage {
  document: string;
  title: string;
  embedding: number[];
}

const passages = new Map<string, StoredPassage[]>(); // by company
const versions = new Map<string, number>(); // "company/document"
const products = new Map<string, Array<Omit<ProductMatch, "similarity"> & { embedding: number[] }>>();

export function cosineSimilarity(a: number[], b: number[]): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}

const round3 = (n: number) => Math.round(n * 1000) / 1000;

export class MemoryPolicyRepository implements PolicyRepository {
  constructor(private readonly organizationId: string) {}

  /** For tests: give this company products with embedded descriptions. */
  static setProducts(organizationId: string, list: Array<Omit<ProductMatch, "similarity"> & { embedding: number[] }>): void {
    products.set(organizationId, list);
  }

  async nearestPassages(embedding: number[], limit: number): Promise<Citation[]> {
    return (passages.get(this.organizationId) ?? [])
      .map((p) => ({ document: p.document, title: p.title, line: p.line, content: p.content, similarity: round3(cosineSimilarity(p.embedding, embedding)) }))
      .sort((x, y) => y.similarity - x.similarity)
      .slice(0, limit);
  }

  async nearestProducts(embedding: number[], limit: number): Promise<ProductMatch[]> {
    return (products.get(this.organizationId) ?? [])
      .map(({ embedding: e, ...p }) => ({ ...p, similarity: round3(cosineSimilarity(e, embedding)) }))
      .sort((x, y) => y.similarity - x.similarity)
      .slice(0, limit);
  }

  async replaceDocument(document: { documentId: string; title: string }, list: Array<PolicyPassage & { embedding: number[] }>): Promise<number> {
    const key = `${this.organizationId}/${document.documentId}`;
    const version = (versions.get(key) ?? 0) + 1;
    versions.set(key, version);
    const others = (passages.get(this.organizationId) ?? []).filter((p) => p.document !== document.documentId);
    passages.set(this.organizationId, [...others, ...list.map((p) => ({ ...p, document: document.documentId, title: document.title }))]);
    return version;
  }
}
