// Which knowledge pieces to (re)embed. Only pieces marked `embed` are ever
// sent to the embedding provider; the handbook's are not, and a vector stored
// for one by mistake is removed.
import { textHash } from "./embedding-text.ts";
import type { KnowledgeChunk } from "./knowledge-sources.ts";

export type KnowledgeEmbeddingPlan = {
  toEmbed: { id: string; text: string; hash: string }[];
  /** Already stored with the same text. */
  unchanged: number;
  /** Pieces that are never embedded (the handbook's). */
  notEmbedded: number;
  /** Stored vectors whose piece is gone or must not be embedded. */
  toRemove: string[];
};

export function planKnowledgeEmbedding(chunks: KnowledgeChunk[], stored: Map<string, string>): KnowledgeEmbeddingPlan {
  const plan: KnowledgeEmbeddingPlan = { toEmbed: [], unchanged: 0, notEmbedded: 0, toRemove: [] };
  const keep = new Set<string>();
  for (const chunk of chunks) {
    if (!chunk.embed) {
      plan.notEmbedded++;
      continue;
    }
    keep.add(chunk.id);
    const hash = textHash(chunk.text);
    if (stored.get(chunk.id) === hash) plan.unchanged++;
    else plan.toEmbed.push({ id: chunk.id, text: chunk.text, hash });
  }
  plan.toRemove = [...stored.keys()].filter((id) => !keep.has(id));
  return plan;
}
