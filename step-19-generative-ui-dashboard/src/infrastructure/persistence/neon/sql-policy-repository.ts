import type { PolicyRepository } from "../../../domain/ports/persistence/policy-repository";
import type { Citation, PolicyPassage, ProductMatch } from "../../../domain/retrieval";
import type { TenantDatabase } from "./tenant-database";

// Policy passages and product descriptions in Neon with pgvector (migration
// 0010), through forTenant like every business query: row-level security
// keeps the search inside the signed-in company, and org_id = $1 says the
// same in the SQL. The company never comes from tool input.
//
// pgvector takes a vector as text, "[0.1,0.2,...]", cast with ::vector.
// `<=>` is cosine distance (0 = same direction); similarity = 1 - distance.
// ORDER BY the distance itself (not the similarity) so an index on the
// column can be used (see NOTES.md for EXPLAIN).

const literal = (v: number[]) => `[${v.join(",")}]`;
const round3 = (n: number) => Math.round(n * 1000) / 1000;

export class SqlPolicyRepository implements PolicyRepository {
  constructor(
    private readonly db: TenantDatabase,
    private readonly organizationId: string,
  ) {}

  nearestPassages(embedding: number[], limit: number): Promise<Citation[]> {
    return this.db.forTenant(this.organizationId, async (query) => {
      const rows = await query(
        `SELECT p.document_id, d.title, p.line, p.content, 1 - (p.embedding <=> $2::vector) AS similarity
         FROM policy_passages p
         JOIN policy_documents d ON d.org_id = p.org_id AND d.document_id = p.document_id
         WHERE p.org_id = $1
         ORDER BY p.embedding <=> $2::vector
         LIMIT $3`,
        [this.organizationId, literal(embedding), limit],
      );
      return rows.map((r) => ({
        document: String(r.document_id),
        title: String(r.title),
        line: Number(r.line),
        content: String(r.content),
        similarity: round3(Number(r.similarity)),
      }));
    });
  }

  nearestProducts(embedding: number[], limit: number): Promise<ProductMatch[]> {
    return this.db.forTenant(this.organizationId, async (query) => {
      const rows = await query(
        `SELECT p.name, c.name AS category, p.description, p.list_price, 1 - (p.description_embedding <=> $2::vector) AS similarity
         FROM products p
         JOIN categories c ON c.org_id = p.org_id AND c.category_id = p.category_id
         WHERE p.org_id = $1 AND p.description_embedding IS NOT NULL
         ORDER BY p.description_embedding <=> $2::vector
         LIMIT $3`,
        [this.organizationId, literal(embedding), limit],
      );
      return rows.map((r) => ({
        product: String(r.name),
        category: String(r.category),
        description: String(r.description),
        listPrice: Number(r.list_price),
        similarity: round3(Number(r.similarity)),
      }));
    });
  }

  replaceDocument(document: { documentId: string; title: string }, passages: Array<PolicyPassage & { embedding: number[] }>, userId: string): Promise<number> {
    // One transaction: readers see the old version or the new one, never a mix.
    return this.db.forTenant(this.organizationId, async (query) => {
      const [{ version }] = await query(
        `INSERT INTO policy_documents (org_id, document_id, title, updated_by) VALUES ($1, $2, $3, $4)
         ON CONFLICT (org_id, document_id) DO UPDATE
           SET title = EXCLUDED.title, version = policy_documents.version + 1, updated_by = EXCLUDED.updated_by, updated_at = now()
         RETURNING version`,
        [this.organizationId, document.documentId, document.title, userId],
      );
      await query(`DELETE FROM policy_passages WHERE org_id = $1 AND document_id = $2`, [this.organizationId, document.documentId]);
      await query(
        `INSERT INTO policy_passages (org_id, document_id, line, content, embedding)
         SELECT $1, $2, p.line, p.content, p.embedding::vector
         FROM unnest($3::integer[], $4::text[], $5::text[]) AS p(line, content, embedding)`,
        [this.organizationId, document.documentId, passages.map((p) => p.line), passages.map((p) => p.content), passages.map((p) => literal(p.embedding))],
      );
      return Number(version);
    });
  }
}
