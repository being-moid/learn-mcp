// The eval gate before a production release (step 18): runs the step 17
// tool-selection evals against STAGING through the Claude API's MCP
// connector, and fails if the pass rate is below evals/tool-selection/baseline.json.
//
//   E2E_TARGET=staging E2E_RUN_ID=<run> ANTHROPIC_API_KEY=... node e2e/eval-gate.ts
//
// It signs up a tagged test user on staging (its own company, deleted
// afterwards by e2e/cleanup.ts like every e2e run), takes an access token
// through the real OAuth flow, and hands it to the eval runner in the
// environment only: it's never printed or written.
//
// Plain TypeScript run directly by Node (type stripping), hence the .ts imports.

import { execFileSync } from "node:child_process";
import { accessToken, registerClient, signUp } from "./lib/client.ts";
import { baseUrl, STEP_DIR, target } from "./lib/config.ts";

if (target() !== "staging") throw new Error("The eval gate runs against staging (E2E_TARGET=staging).");
if (!process.env.ANTHROPIC_API_KEY) throw new Error("ANTHROPIC_API_KEY isn't set: add it as a secret of the GitHub 'staging' environment.");

const user = await signUp("evals");
const token = await accessToken(user, await registerClient());
execFileSync("node", ["evals/tool-selection/run.ts", "--gate"], {
  cwd: STEP_DIR,
  stdio: "inherit",
  env: { ...process.env, EVAL_MCP_URL: `${baseUrl()}/mcp`, EVAL_MCP_TOKEN: token },
});
