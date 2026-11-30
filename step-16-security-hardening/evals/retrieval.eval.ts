import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { getPlatformProxy } from "wrangler";
import type { Client } from "@neondatabase/serverless";
import { POLICY_SETS } from "../db/content/policies.ts";
import { connectToBranch } from "../db/lib/neon-branch.ts";
import { PolicyService } from "../src/application/services/policy-service";
import { thresholdsFor } from "../src/domain/retrieval";
import { WorkersAiEmbedder } from "../src/infrastructure/ai/workers-ai-embedder";
import { SqlPolicyRepository } from "../src/infrastructure/persistence/neon/sql-policy-repository";
import { appDatabase, TEST_BRANCH } from "../test-db/app-database";
import { membership } from "../test/fakes/memberships";
import { evaluate, type EvalQuestion } from "./retrieval";
import questionSet from "./retrieval.json";

// The measured run of the question set: bge-m3 on Workers AI (through
// getPlatformProxy, so with your Wrangler login and no API token) and
// pgvector on Neon (step-08-dev unless NEON_BRANCH says otherwise), as
// stockroom_app under row-level security. Each policy set is loaded into a
// throwaway company through add_policy_document's own code path, the
// questions are asked, and the companies are deleted. It prints every
// question's best similarity, for tuning the threshold.

for (const binding of ["HYPERDRIVE", "HYPERDRIVE_PROJECTOR", "HYPERDRIVE_ENTERPRISE"]) {
  process.env[`CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_${binding}`] ??= "postgres://unused:unused@127.0.0.1:1/unused";
}

const run = `eval-${Date.now().toString(36)}`;
let proxy: Awaited<ReturnType<typeof getPlatformProxy<{ AI: Ai }>>>;
let client: Client;
const services = new Map<string, PolicyService>();

beforeAll(async () => {
  proxy = await getPlatformProxy<{ AI: Ai }>();
  client = await connectToBranch(TEST_BRANCH);
  const embedder = new WorkersAiEmbedder(proxy.env.AI);
  for (const [set, docs] of Object.entries(POLICY_SETS)) {
    const org = `${run}-${set}`;
    const service = new PolicyService(new SqlPolicyRepository(appDatabase(client), org), embedder, membership("eval", org, "owner"));
    for (const d of docs) await service.addDocument(d.documentId, d.title, d.text);
    services.set(set, service);
  }
});

afterAll(async () => {
  if (client) {
    for (const set of Object.keys(POLICY_SETS)) {
      await client.query("BEGIN");
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [`${run}-${set}`]);
      await client.query("DELETE FROM policy_documents WHERE org_id = $1", [`${run}-${set}`]);
      await client.query("COMMIT");
    }
    await client.end();
  }
  await proxy?.dispose();
});

it("measures found-in-the-top-three and abstentions with the real model", async () => {
  const report = await evaluate(questionSet.questions as EvalQuestion[], (q) => services.get(q.set)!.searchPolicies(q.question));
  // Written to a file (Vitest keeps a passing test's console quiet), and
  // committed: it's the record NOTES.md quotes.
  const threshold = thresholdsFor("@cf/baai/bge-m3").policy;
  writeFileSync(
    join(import.meta.dirname, "results-bge-m3.json"),
    JSON.stringify({ model: "@cf/baai/bge-m3", threshold, found: `${report.found}/${report.answerable}`, abstained: `${report.abstained}/${report.offTopic}`, rows: report.rows }, null, 2) + "\n",
  );
  expect(report.found).toBeGreaterThanOrEqual(report.answerable - 1);
  expect(report.abstained).toBe(report.offTopic);
});
