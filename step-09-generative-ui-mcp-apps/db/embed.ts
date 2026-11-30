// Loads a company's sales policies (one passage per rule) and its product
// descriptions, with their embeddings, into its business database.
//
//   npm run embed -- --branch step-08-dev --org <organization ID> --set standard
//   npm run embed -- --branch step-08 --org <ID> --set strict --database stockroom_enterprise
//
// The embeddings come from the same model the Worker uses, bge-m3 on
// Workers AI, through Wrangler's getPlatformProxy: it gives this script the
// Worker's AI binding, signed in with your Wrangler login, so there is no API
// token to keep. Passages and questions must come from the same model: a
// different model's numbers mean something else, and every search would be
// comparing unrelated things.
//
// Safe to run again: each document replaces the previous version (in one
// transaction), and descriptions are overwritten.
//
// Plain TypeScript run directly by Node (type stripping).

import { getPlatformProxy } from "wrangler";
import { POLICY_SETS, PRODUCT_DESCRIPTIONS } from "./content/policies.ts";
import { setTenant } from "./lib/companies.ts";
import { connectToBranch, fail, parseArgs } from "./lib/neon-branch.ts";

const MODEL = "@cf/baai/bge-m3";
const DIMENSIONS = 1024;

const { flags } = parseArgs(process.argv.slice(2));
const org = flags.get("org");
const set = flags.get("set");
if (!org || !/^[A-Za-z0-9_-]{1,64}$/.test(org)) fail("Say which company: --org <organization ID>.");
if (!set || !POLICY_SETS[set]) fail(`Say which policies to load: --set ${Object.keys(POLICY_SETS).join(" or ")}.`);

// The Worker's other bindings start locally too; the Hyperdrive ones need a
// local address to start, though this script never uses them.
for (const binding of ["HYPERDRIVE", "HYPERDRIVE_PROJECTOR", "HYPERDRIVE_ENTERPRISE"]) {
  process.env[`CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_${binding}`] ??= "postgres://unused:unused@127.0.0.1:1/unused";
}
const proxy = await getPlatformProxy<{ AI: Ai }>();

async function embed(texts: string[]): Promise<number[][]> {
  const out: number[][] = [];
  for (let i = 0; i < texts.length; i += 20) {
    const batch = texts.slice(i, i + 20);
    const { data } = (await proxy.env.AI.run(MODEL, { text: batch })) as { data: number[][] };
    if (data?.length !== batch.length || data.some((v) => v.length !== DIMENSIONS)) {
      throw new Error(`Workers AI returned embeddings of the wrong shape (expected ${batch.length} x ${DIMENSIONS}).`);
    }
    out.push(...data);
  }
  return out;
}

// One passage per numbered rule, the rule's number as its line (the Worker's
// splitIntoPassages does the same for add_policy_document).
function passages(text: string): Array<{ line: number; content: string }> {
  return text
    .split("\n")
    .map((l) => l.trim().match(/^(\d{1,3})[.)]\s+(.+)$/))
    .filter((m): m is RegExpMatchArray => m !== null)
    .map((m) => ({ line: Number(m[1]), content: m[2] }));
}

const literal = (v: number[]) => `[${v.join(",")}]`;
const client = await connectToBranch(flags.get("branch"), flags.get("database") || "neondb");
try {
  await client.query("BEGIN");
  await setTenant(client, org);
  for (const doc of POLICY_SETS[set]) {
    const rules = passages(doc.text);
    const vectors = await embed(rules.map((r) => r.content));
    await client.query(
      `INSERT INTO policy_documents (org_id, document_id, title, updated_by) VALUES ($1, $2, $3, 'npm run embed')
       ON CONFLICT (org_id, document_id) DO UPDATE SET title = EXCLUDED.title, version = policy_documents.version + 1, updated_at = now(), updated_by = EXCLUDED.updated_by`,
      [org, doc.documentId, doc.title],
    );
    await client.query("DELETE FROM policy_passages WHERE org_id = $1 AND document_id = $2", [org, doc.documentId]);
    for (const [i, rule] of rules.entries()) {
      await client.query("INSERT INTO policy_passages (org_id, document_id, line, content, embedding) VALUES ($1, $2, $3, $4, $5::vector)", [
        org,
        doc.documentId,
        rule.line,
        rule.content,
        literal(vectors[i]),
      ]);
    }
    console.log(`${doc.documentId}: ${rules.length} passage(s)`);
  }

  const { rows } = await client.query("SELECT product_id, name FROM products WHERE org_id = $1 ORDER BY product_id", [org]);
  const described = rows.filter((r) => PRODUCT_DESCRIPTIONS[r.name as string]);
  const vectors = await embed(described.map((r) => `${r.name}: ${PRODUCT_DESCRIPTIONS[r.name as string]}`));
  for (const [i, r] of described.entries()) {
    await client.query("UPDATE products SET description = $3, description_embedding = $4::vector WHERE org_id = $1 AND product_id = $2", [
      org,
      r.product_id,
      PRODUCT_DESCRIPTIONS[r.name as string],
      literal(vectors[i]),
    ]);
  }
  console.log(`products: ${described.length} of ${rows.length} described and embedded`);
  await client.query("COMMIT");
  console.log(`Done: company ${org} has the ${set} policies, embedded with ${MODEL}.`);
} catch (err) {
  await client.query("ROLLBACK");
  fail(`Nothing was loaded: ${err instanceof Error ? err.message : String(err)}`);
} finally {
  await client.end();
  await proxy.dispose();
}
