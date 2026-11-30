import { EMBEDDING_DIMENSIONS, type Embedder } from "../../domain/retrieval";

// A deterministic stand-in for bge-m3, for unit tests and CI: no network, the
// same numbers every run. It isn't a language model: it hashes each word
// (lowercased, with a crude plural/-ing trim and common words dropped) into
// a 1,024-number vector, so texts that share words point the same way and
// texts that don't are nearly unrelated. That's enough to test the plumbing
// (dimensions, citations, thresholds, tenant scoping) and to catch a
// retrieval regression; the real model is measured by `npm run eval:retrieval`.

export const TEST_EMBEDDER = "test-hash-v1";

const STOP = new Set(
  "a an and are as at be by can do does for from has have how i if in is it its may me my of on or our the their them they this to up we what when which who will with you your".split(" "),
);

function words(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9%]+/g, " ")
    .split(" ")
    .filter((w) => w.length > 1 && !STOP.has(w))
    .map((w) => w.replace(/(ing|es|s)$/, "") || w);
}

// FNV-1a: a small, stable string hash.
function hash(text: string, seed: number): number {
  let h = 2166136261 ^ seed;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export class TestEmbedder implements Embedder {
  readonly model = TEST_EMBEDDER;

  async embed(texts: string[]): Promise<number[][]> {
    return texts.map((text) => {
      const v = new Array<number>(EMBEDDING_DIMENSIONS).fill(0);
      for (const w of words(text)) {
        // Two slots per word with signs, so unrelated words rarely line up.
        for (const seed of [1, 2]) {
          const h = hash(w, seed);
          v[h % EMBEDDING_DIMENSIONS] += h & 1 ? 1 : -1;
        }
      }
      const norm = Math.sqrt(v.reduce((s, x) => s + x * x, 0)) || 1;
      return v.map((x) => x / norm);
    });
  }
}
