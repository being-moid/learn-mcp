import { checkEmbeddings, type Embedder } from "../../domain/retrieval";

// Embeddings from Workers AI: @cf/baai/bge-m3, 1,024 numbers per text,
// through the Worker's AI binding (no API key: the binding is the permission).
// The scripts (npm run embed, npm run eval:retrieval) reach the same binding
// through Wrangler's getPlatformProxy, so passages and questions are always
// embedded by the same model.

export const BGE_M3 = "@cf/baai/bge-m3";
// Workers AI takes a batch of texts per call; smaller batches keep each call
// well inside its limits.
const BATCH = 20;

export class WorkersAiEmbedder implements Embedder {
  readonly model = BGE_M3;

  constructor(private readonly ai: Ai) {}

  async embed(texts: string[]): Promise<number[][]> {
    const out: number[][] = [];
    for (let i = 0; i < texts.length; i += BATCH) {
      const batch = texts.slice(i, i + BATCH);
      const result = (await this.ai.run(BGE_M3, { text: batch })) as { data?: number[][] };
      out.push(...checkEmbeddings(result.data, batch.length));
    }
    return out;
  }
}
