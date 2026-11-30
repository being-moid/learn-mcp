import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// The database tests: the sales SQL run for real against a Neon branch
// (default dev; set NEON_BRANCH to change it), from Node. The Workers-runtime
// tests (vitest.config.ts) can't reach a database, so this is where the
// queries themselves are checked. Run with: npm run test:db
export default defineConfig({
  // The SQL code opens custom spans (step 17) through "cloudflare:workers",
  // which only exists in the Workers runtime: a stub stands in for it here.
  resolve: { alias: { "cloudflare:workers": fileURLToPath(new URL("./test-db/cloudflare-workers-stub.ts", import.meta.url).href) } },
  test: {
    include: ["test-db/**/*.db.ts"],
    environment: "node",
    // One file at a time: they share one Neon branch, and the slow tenancy
    // and matrix files time out when everything runs at once.
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});
