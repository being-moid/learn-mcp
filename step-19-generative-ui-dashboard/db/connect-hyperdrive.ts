// Gives the two login roles (Neon migration 0007) a password and points a
// Hyperdrive config at each tenant database as the role that needs it:
//
//   production (--branch step-08):
//   learn-mcp-step-08-app             stockroom_app        shared database (binding HYPERDRIVE)
//   learn-mcp-step-08-projector       stockroom_projector  shared database: read models (binding HYPERDRIVE_PROJECTOR)
//   learn-mcp-step-08-enterprise-app  stockroom_app        the enterprise company's own database (binding HYPERDRIVE_ENTERPRISE)
//
//   staging (--branch step-09, step 18; env.staging in wrangler.jsonc):
//   learn-mcp-step-09-app             stockroom_app        shared database (HYPERDRIVE, and HYPERDRIVE_ENTERPRISE: see below)
//   learn-mcp-step-09-projector       stockroom_projector  read models (HYPERDRIVE_PROJECTOR)
//
// The free plans allow 10 Neon branches and 10 Hyperdrive configs, all in
// use. Step 09 never used the step-09 branch or its two configs (it shares
// step 08's), so step 18's staging takes them: its data is apart from
// production's. There's no room for a third, enterprise config, so staging
// has no dedicated-database tier: its HYPERDRIVE_ENTERPRISE is the shared
// config, and no staging company is placed on the enterprise tier.
//
// Roles belong to the branch, not to one database, so stockroom_app gets one
// new password per run, given to both of its configs.
//
//   npm run db:connect-hyperdrive -- --branch step-08
//
// Each run makes new passwords, sets them in Postgres and gives them to
// Hyperdrive in the same breath, so this is also how to rotate them. They're
// random, live only in this process's memory and in Hyperdrive, and are never
// printed: nobody needs to know them.
//
// Both configs:
//   * use the branch's direct host, not Neon's pooler: Hyperdrive is the pool,
//     and a pool in front of a pool only adds a hop;
//   * have query caching off. Hyperdrive's cache keys on the SQL text and its
//     parameters. Our tenant comes from set_config in the same transaction,
//     which the cache doesn't see, so a cached answer for one company could be
//     handed to another.
//
// Plain TypeScript run directly by Node (type stripping).

import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { connectToBranch, fail, parseArgs } from "./lib/neon-branch.ts";

const NEON_PROJECT_ID = "plain-sunset-81517557";
const CONFIGS_BY_BRANCH: Record<string, Array<{ name: string; role: string; database: string }>> = {
  "step-08": [
    { name: "learn-mcp-step-08-app", role: "stockroom_app", database: "neondb" },
    { name: "learn-mcp-step-08-projector", role: "stockroom_projector", database: "neondb" },
    { name: "learn-mcp-step-08-enterprise-app", role: "stockroom_app", database: "stockroom_enterprise" },
  ],
  "step-09": [
    { name: "learn-mcp-step-09-app", role: "stockroom_app", database: "neondb" },
    { name: "learn-mcp-step-09-projector", role: "stockroom_projector", database: "neondb" },
  ],
};

const { flags } = parseArgs(process.argv.slice(2));
const branch = flags.get("branch") ?? "";
const CONFIGS = CONFIGS_BY_BRANCH[branch];
if (!CONFIGS) fail("Hyperdrive serves the deployed Workers: --branch step-08 (production) or --branch step-09 (step 18 staging).");

function wrangler(args: string[]): string {
  return execFileSync("npx", ["--no-install", "wrangler", ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

// The owner's connection string gives the branch's direct host and database.
const ownerUrl = new URL(
  execFileSync("npx", ["--no-install", "neonctl", "connection-string", branch, "--project-id", NEON_PROJECT_ID, "--database-name", "neondb", "--role-name", "neondb_owner"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
  }).trim(),
);

// Existing configs by name, so a second run updates rather than duplicates.
const existing = new Map<string, string>();
for (const line of wrangler(["hyperdrive", "list"]).split("\n")) {
  const match = line.match(/([0-9a-f]{32})\s*│\s*(learn-mcp-step-0[89]-[a-z-]+)\b/);
  if (match) existing.set(match[2], match[1]);
}

const client = await connectToBranch(branch);
try {
  // One password per role, set once, then given to every config of that role.
  const passwords = new Map<string, string>();
  for (const role of new Set(CONFIGS.map((c) => c.role))) {
    // 32 characters from 24 random bytes: far more than the 60 bits of
    // entropy Neon requires for passwords set with SQL.
    const password = randomBytes(24).toString("base64url");
    // ALTER ROLE can't take parameters, so format() quotes the name (%I) and
    // the password (%L) safely, and the result is run as is.
    const [{ statement }] = (await client.query("SELECT format('ALTER ROLE %I LOGIN PASSWORD %L', $1::text, $2::text) AS statement", [role, password])).rows as Array<{ statement: string }>;
    await client.query(statement);
    passwords.set(role, password);
  }
  for (const { name, role, database } of CONFIGS) {
    const password = passwords.get(role)!;
    const url = new URL(ownerUrl.toString());
    url.username = role;
    url.password = password;
    url.pathname = `/${database}`;
    url.search = "";
    const id = existing.get(name);
    if (id) {
      wrangler(["hyperdrive", "update", id, "--connection-string", url.toString(), "--caching-disabled"]);
      console.log(`${name}: updated (${id}), new password for ${role}`);
    } else {
      const out = wrangler(["hyperdrive", "create", name, "--connection-string", url.toString(), "--sslmode", "require", "--caching-disabled"]);
      const created = out.match(/"id":\s*"([0-9a-f]{32})"/)?.[1] ?? out.match(/\b([0-9a-f]{32})\b/)?.[1];
      console.log(`${name}: created${created ? ` (${created})` : ""} for ${role}`);
    }
  }
} catch (err) {
  // Never echo the command: it holds a connection string.
  fail(`Stopped: ${err instanceof Error ? err.message.split("\n")[0].replace(/postgres(ql)?:\/\/\S+/g, "<connection string>") : String(err)}`);
} finally {
  await client.end();
}
console.log("Put the IDs in wrangler.jsonc (hyperdrive bindings HYPERDRIVE, HYPERDRIVE_PROJECTOR and HYPERDRIVE_ENTERPRISE; env.staging for step-09).");
