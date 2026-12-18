// One embedding pass: decide what needs (re)embedding, then embed it in
// batches, saving after each batch so a stopped run loses at most one.
import { batchTexts, checkedEmbed, withRetry, type Embedder } from "./embedder.ts";
import { listingText, textHash, type EmbedListingRow, type TextFormat } from "./embedding-text.ts";
import type { VectorStore } from "./vectors.ts";

export type EmbeddingPlan = {
  toEmbed: { id: string; text: string; hash: string }[];
  /** Already stored with the same text. */
  unchanged: number;
  /** No remarks, or nothing left after removing contact details. */
  emptyText: number;
  /** Rows repeating an earlier row's L_ListingID (the first one wins). */
  duplicateIds: number;
  missingId: number;
  /** Stored listings that are no longer in the source. */
  toRemove: string[];
};

export function planEmbedding(
  rows: EmbedListingRow[],
  stored: Map<string, string>,
  format: TextFormat,
  limit?: number,
): EmbeddingPlan {
  const plan: EmbeddingPlan = { toEmbed: [], unchanged: 0, emptyText: 0, duplicateIds: 0, missingId: 0, toRemove: [] };
  const seen = new Set<string>();
  /** Listings that still have text to match on; any other stored listing is removed. */
  const keep = new Set<string>();
  for (const row of rows) {
    const id = row.L_ListingID?.trim();
    if (!id) {
      plan.missingId++;
      continue;
    }
    if (seen.has(id)) {
      plan.duplicateIds++;
      continue;
    }
    seen.add(id);
    const text = listingText(row, format);
    if (!text) {
      plan.emptyText++;
      continue;
    }
    keep.add(id);
    const hash = textHash(text);
    if (stored.get(id) === hash) plan.unchanged++;
    else plan.toEmbed.push({ id, text, hash });
  }
  // Gone from the source, or its text became empty: it can no longer be matched.
  plan.toRemove = [...stored.keys()].filter((id) => !keep.has(id));
  if (limit !== undefined) plan.toEmbed = plan.toEmbed.slice(0, limit);
  return plan;
}

export async function runEmbedding(
  plan: Pick<EmbeddingPlan, "toEmbed" | "toRemove">,
  embedder: Embedder,
  store: VectorStore,
  onBatch?: (done: number, total: number) => void,
): Promise<{ embedded: number; removed: number }> {
  const total = plan.toEmbed.length;
  let done = 0;
  for (const batch of batchTexts(plan.toEmbed.map((item) => item.text), embedder.maxInputs, embedder.maxTokens)) {
    const items = plan.toEmbed.slice(done, done + batch.length);
    const vectors = await withRetry(() => checkedEmbed(embedder, batch, "document"));
    store.put(items.map((item, i) => ({ id: item.id, hash: item.hash, vector: vectors[i] })));
    done += batch.length;
    onBatch?.(done, total);
  }
  store.remove(plan.toRemove);
  return { embedded: done, removed: plan.toRemove.length };
}
