import { defineConfig } from "vitest/config";

// The measured retrieval run (npm run eval:retrieval): the real model on
// Workers AI and real pgvector on a Neon branch, from Node. Slow and it costs
// a few Workers AI calls, so it's not part of npm test; CI runs the same
// question set with the test embedder instead (test/evals/).
export default defineConfig({
  test: {
    include: ["evals/**/*.eval.ts"],
    environment: "node",
    testTimeout: 300_000,
    hookTimeout: 120_000,
  },
});
