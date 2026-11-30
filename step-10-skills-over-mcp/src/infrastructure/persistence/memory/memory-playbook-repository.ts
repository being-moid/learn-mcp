import type { PlaybookRepository } from "../../../domain/ports/persistence/playbook-repository";
import type { Playbook } from "../../../domain/skills";

// Stands in for company_playbook in the Workers-runtime tests
// (DATABASE_FOR_TESTS=memory), keyed by company. Test-only: it keeps rows in
// memory; the Worker's live in Neon (SqlPlaybookRepository).
const rows = new Map<string, Playbook>();

export class MemoryPlaybookRepository implements PlaybookRepository {
  constructor(private readonly organizationId: string) {}

  async get(): Promise<Playbook | null> {
    return rows.get(this.organizationId) ?? null;
  }

  async save(p: Pick<Playbook, "salesTargets" | "productTerms" | "signOffSteps">): Promise<Playbook> {
    const saved = { ...p, version: (rows.get(this.organizationId)?.version ?? 0) + 1, updatedAt: new Date().toISOString() };
    rows.set(this.organizationId, saved);
    return saved;
  }
}
