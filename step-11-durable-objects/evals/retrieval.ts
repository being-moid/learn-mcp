// Scoring for the retrieval question set (evals/retrieval.json), shared by
// the measured run with the real model (evals/run-retrieval.ts) and the CI
// run with the test embedder (test/evals/retrieval.test.ts).
//
// Two numbers:
//   found       questions the policies answer whose expected rule is in the
//               top three results shown (above the threshold)
//   abstained   questions they don't answer where the search abstained

import type { PolicySearchResult } from "../src/domain/retrieval";

export interface EvalQuestion {
  set: string;
  question: string;
  expect: { document: string; line: number } | "abstain";
}

export interface EvalRow {
  question: string;
  set: string;
  expected: string;
  got: string;
  ok: boolean;
  bestSimilarity: number | null;
}

export interface EvalReport {
  found: number;
  answerable: number;
  abstained: number;
  offTopic: number;
  rows: EvalRow[];
}

export async function evaluate(questions: EvalQuestion[], search: (q: EvalQuestion) => Promise<PolicySearchResult>): Promise<EvalReport> {
  const rows: EvalRow[] = [];
  for (const q of questions) {
    const result = await search(q);
    const got = result.abstained ? "abstain" : result.passages.map((p) => `${p.document}:${p.line}`).join(", ");
    const best = result.abstained ? result.bestSimilarity : result.passages[0]?.similarity ?? null;
    const ok =
      q.expect === "abstain"
        ? result.abstained
        : !result.abstained && result.passages.some((p) => p.document === (q.expect as { document: string }).document && p.line === (q.expect as { line: number }).line);
    rows.push({ question: q.question, set: q.set, expected: q.expect === "abstain" ? "abstain" : `${q.expect.document}:${q.expect.line}`, got, ok, bestSimilarity: best });
  }
  const answerable = questions.filter((q) => q.expect !== "abstain").length;
  return {
    found: rows.filter((r) => r.ok && r.expected !== "abstain").length,
    answerable,
    abstained: rows.filter((r) => r.ok && r.expected === "abstain").length,
    offTopic: questions.length - answerable,
    rows,
  };
}
