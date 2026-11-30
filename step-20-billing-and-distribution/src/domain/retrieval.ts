// Search by meaning (step 08): passages, embeddings, citations and abstaining.
//
// An embedding is a list of numbers a model makes from a text, so that texts
// with similar meaning get lists that point the same way. The search embeds
// the question with the SAME model as the passages (a different model's
// numbers mean something else entirely), then asks Postgres for the passages
// whose embeddings are nearest: smallest cosine distance, `<=>` in pgvector.
// Similarity is 1 - distance: 1 is the same direction, 0 unrelated.

/** bge-m3 makes 1,024 numbers per text; the column is vector(1024). */
export const EMBEDDING_DIMENSIONS = 1024;

/** Turns texts into embeddings, one per text, in order. */
export interface Embedder {
  /** Which model made the numbers, recorded so a mismatch can be spotted. */
  readonly model: string;
  embed(texts: string[]): Promise<number[][]>;
}

/** Fails loudly if any embedding isn't EMBEDDING_DIMENSIONS long, or isn't numbers. */
export function checkEmbeddings(vectors: unknown, expected: number): number[][] {
  if (!Array.isArray(vectors) || vectors.length !== expected) {
    throw new Error(`The embedder returned ${Array.isArray(vectors) ? vectors.length : "no"} embeddings for ${expected} text(s).`);
  }
  for (const v of vectors) {
    if (!Array.isArray(v) || v.length !== EMBEDDING_DIMENSIONS || !v.every((n) => typeof n === "number" && Number.isFinite(n))) {
      throw new Error(`An embedding has ${Array.isArray(v) ? v.length : "no"} numbers; the column needs exactly ${EMBEDDING_DIMENSIONS}.`);
    }
  }
  return vectors as number[][];
}

/** One rule of a policy document: what gets embedded and cited. */
export interface PolicyPassage {
  line: number;
  content: string;
}

export const DOCUMENT_LIMITS = { characters: 20_000, rules: 50, ruleCharacters: 1_000 } as const;

/**
 * Splits a policy document into one passage per numbered rule ("1. ...",
 * "2) ..."). A line that doesn't start a rule continues the one before it;
 * text before the first rule (a title, an intro) isn't a rule and isn't
 * stored. The rule's own number is its line, so a citation matches what a
 * person sees in the document.
 */
export function splitIntoPassages(text: string): PolicyPassage[] {
  if (text.length > DOCUMENT_LIMITS.characters) throw new RangeError(`The document has ${text.length} characters; the limit is ${DOCUMENT_LIMITS.characters.toLocaleString("en-US")}.`);
  const passages: PolicyPassage[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const rule = line.match(/^(\d{1,3})[.)]\s+(.+)$/);
    if (rule) passages.push({ line: Number(rule[1]), content: rule[2].trim() });
    else if (passages.length) passages[passages.length - 1].content += ` ${line}`;
  }
  if (passages.length === 0) throw new RangeError('The document has no numbered rules. Write each rule on its own line, starting "1.", "2." and so on.');
  if (passages.length > DOCUMENT_LIMITS.rules) throw new RangeError(`The document has ${passages.length} rules; the limit is ${DOCUMENT_LIMITS.rules}.`);
  const seen = new Set<number>();
  for (const p of passages) {
    if (seen.has(p.line)) throw new RangeError(`Rule ${p.line} appears twice. Number each rule once.`);
    seen.add(p.line);
    if (p.content.length > DOCUMENT_LIMITS.ruleCharacters) throw new RangeError(`Rule ${p.line} has ${p.content.length} characters; the limit is ${DOCUMENT_LIMITS.ruleCharacters}.`);
  }
  return passages;
}

/** A passage found by a search, with where it came from. */
export interface Citation {
  document: string;
  title: string;
  line: number;
  content: string;
  /** 1 - cosine distance, rounded to three places. */
  similarity: number;
}

export type PolicySearchResult = { abstained: false; passages: Citation[] } | { abstained: true; passages: []; bestSimilarity: number | null };

export interface ProductMatch {
  product: string;
  category: string;
  description: string;
  listPrice: number;
  similarity: number;
}

/**
 * The lowest similarity a result needs to be shown, per embedding model
 * (each model spreads similarities differently). Below it the search
 * abstains: it says the policies don't cover the question rather than
 * offering the closest wrong rule. Tuned with the question set
 * (evals/retrieval.json, `npm run eval:retrieval`); see NOTES.md.
 */
export const THRESHOLDS: Record<string, { policy: number; product: number }> = {
  "@cf/baai/bge-m3": { policy: 0.55, product: 0.45 },
  "test-hash-v1": { policy: 0.2, product: 0.15 },
};

export function thresholdsFor(model: string): { policy: number; product: number } {
  const t = THRESHOLDS[model];
  if (!t) throw new Error(`No search thresholds for the embedding model ${model}: tune them with the question set first.`);
  return t;
}
