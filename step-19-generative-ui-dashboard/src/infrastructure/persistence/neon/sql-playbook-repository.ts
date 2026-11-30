import type { PlaybookRepository } from "../../../domain/ports/persistence/playbook-repository";
import type { Playbook } from "../../../domain/skills";
import type { TenantDatabase } from "./tenant-database";

// company_playbook (Neon migration 0012), in the company's own database as
// the router picks it, through forTenant under row-level security.
export class SqlPlaybookRepository implements PlaybookRepository {
  constructor(
    private readonly db: TenantDatabase,
    private readonly organizationId: string,
  ) {}

  get(): Promise<Playbook | null> {
    return this.db.forTenant(this.organizationId, async (query) => {
      const [row] = await query(
        `SELECT sales_targets, product_terms, sign_off_steps, version, updated_at FROM company_playbook WHERE org_id = $1`,
        [this.organizationId],
      );
      return row ? toPlaybook(row) : null;
    });
  }

  save(p: Pick<Playbook, "salesTargets" | "productTerms" | "signOffSteps">, userId: string): Promise<Playbook> {
    return this.db.forTenant(this.organizationId, async (query) => {
      const [row] = await query(
        `INSERT INTO company_playbook (org_id, sales_targets, product_terms, sign_off_steps, updated_by) VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (org_id) DO UPDATE SET sales_targets = EXCLUDED.sales_targets, product_terms = EXCLUDED.product_terms,
           sign_off_steps = EXCLUDED.sign_off_steps, updated_by = EXCLUDED.updated_by, version = company_playbook.version + 1, updated_at = now()
         RETURNING sales_targets, product_terms, sign_off_steps, version, updated_at`,
        [this.organizationId, p.salesTargets, p.productTerms, p.signOffSteps, userId],
      );
      return toPlaybook(row);
    });
  }
}

function toPlaybook(row: Record<string, unknown>): Playbook {
  return {
    salesTargets: String(row.sales_targets),
    productTerms: String(row.product_terms),
    signOffSteps: String(row.sign_off_steps),
    version: Number(row.version),
    updatedAt: new Date(row.updated_at as string).toISOString(),
  };
}
