import type { TenantPlacement } from "../../tenant";

/** Where each company's business data lives (D1 organization_database). */
export interface TenantPlacementReader {
  /** The company's placement; the shared database when there's no entry. */
  placementOf(organizationId: string): Promise<TenantPlacement>;
}
