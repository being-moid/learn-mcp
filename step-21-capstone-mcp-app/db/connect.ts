// Connects the Worker to the inventory database as stockroom_app (no
// BYPASSRLS), in one run:
//
//   1. gives stockroom_app a new random password on the branch (LOGIN);
//   2. builds its connection string to the branch's direct host;
//   3. hands it to `wrangler secret put NEON_APP_URL` (with --env for staging).
//
//   node db/connect.ts --branch main               production (learn-mcp-step-21)
//   node db/connect.ts --branch staging --env staging
//
// The password lives only in this process's memory and in the Worker's
// secret: it's never printed or written, and nobody needs to know it. Each
// run makes a new one, so this is also how to rotate it. (With a free
// Hyperdrive config, point one at this string instead and bind it: DESIGN.md.)
//
// Plain TypeScript run directly by Node (type stripping).

import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { connectToBranch, fail, parseArgs } from "./lib/neon-branch.ts";

const NEON_PROJECT_ID = "holy-meadow-31517959";
const { flags } = parseArgs(process.argv.slice(2));
const branch = flags.get("branch");
const wranglerEnv = flags.get("env");
if (!branch) fail("Usage: node db/connect.ts --branch main | --branch staging --env staging");

const ownerUrl = new URL(
  execFileSync("npx", ["--no-install", "neonctl", "connection-string", branch, "--project-id", NEON_PROJECT_ID, "--database-name", "neondb", "--role-name", "neondb_owner"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
  }).trim(),
);

const password = randomBytes(24).toString("base64url");
const client = await connectToBranch(branch);
try {
  // ALTER ROLE takes no parameters: format() quotes the name and the password safely.
  const [{ statement }] = (await client.query("SELECT format('ALTER ROLE %I LOGIN PASSWORD %L', 'stockroom_app', $1::text) AS statement", [password])).rows as Array<{ statement: string }>;
  await client.query(statement);
} catch (err) {
  fail(`Stopped: ${err instanceof Error ? err.message.split("\n")[0] : String(err)}`);
} finally {
  await client.end();
}

const url = new URL(ownerUrl.toString());
url.username = "stockroom_app";
url.password = password;
url.pathname = "/neondb";
url.search = "?sslmode=require";

const args = ["--no-install", "wrangler", "secret", "put", "NEON_APP_URL", ...(wranglerEnv ? ["--env", wranglerEnv] : [])];
execFileSync("npx", args, { input: url.toString(), stdio: ["pipe", "ignore", "inherit"] });
console.log(`NEON_APP_URL set on the Worker${wranglerEnv ? ` (env ${wranglerEnv})` : ""}: stockroom_app on branch ${branch}, with a new password.`);
