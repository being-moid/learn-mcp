import { describe, expect, it } from "vitest";
import { PolicyService } from "../../src/application/services/policy-service";
import { TestEmbedder, TEST_EMBEDDER } from "../../src/infrastructure/ai/test-embedder";
import { MemoryPolicyRepository } from "../../src/infrastructure/persistence/memory/memory-policy-repository";
import { POLICY_SETS } from "../../db/content/policies";
import { evaluate, type EvalQuestion } from "../../evals/retrieval";
import questionSet from "../../evals/retrieval.json";
import baseline from "../../evals/baseline.json";
import { membership } from "../fakes/memberships";

// The retrieval question set in CI (npm test): the deterministic test
// embedder and the in-memory search, which ranks exactly as the SQL does.
// It fails the build if found-in-the-top-three or correct abstentions drop
// below the baseline in evals/baseline.json. The real model is measured by
// `npm run eval:retrieval`, whose numbers go in NOTES.md.

describe("retrieval question set (test embedder)", () => {
  it("doesn't get worse than the baseline", async () => {
    const embedder = new TestEmbedder();
    const services = new Map<string, PolicyService>();
    for (const [set, documents] of Object.entries(POLICY_SETS)) {
      const org = `eval-${set}-${crypto.randomUUID()}`;
      const service = new PolicyService(new MemoryPolicyRepository(org), embedder, membership("admin", org, "owner"));
      for (const d of documents) await service.addDocument(d.documentId, d.title, d.text);
      services.set(set, service);
    }
    const report = await evaluate(questionSet.questions as EvalQuestion[], (q) => services.get(q.set)!.searchPolicies(q.question));
    const floor = baseline[TEST_EMBEDDER as keyof typeof baseline];
    if (process.env.SHOW_EVAL) console.table(report.rows);
    expect(report.found, JSON.stringify(report.rows.filter((r) => !r.ok))).toBeGreaterThanOrEqual(floor.found);
    expect(report.abstained).toBeGreaterThanOrEqual(floor.abstained);
  });
});
