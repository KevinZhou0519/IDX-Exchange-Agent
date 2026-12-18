// Ranks listings against a query vector. Every candidate is scored exactly
// (no approximate index), so filtering first never loses a match.
import type { VectorStore } from "./vectors.ts";

export type VectorIndex = { ids: string[]; matrix: Float32Array; dimensions: number; model: string };

export function indexFromStore(store: VectorStore, model: string, dimensions: number): VectorIndex {
  return { ...store.load(), dimensions, model };
}

/** Best first by dot product (cosine, since vectors are normalized); ties by id. `candidates` null means all. */
export function rankByVector(
  index: VectorIndex,
  query: Float32Array,
  candidates: Set<string> | null,
  limit: number,
): { id: string; score: number }[] {
  const { ids, matrix, dimensions } = index;
  if (query.length !== dimensions) throw new Error(`Query vector has size ${query.length}, expected ${dimensions}.`);
  const scored: { id: string; score: number }[] = [];
  for (let row = 0; row < ids.length; row++) {
    if (candidates && !candidates.has(ids[row])) continue;
    let score = 0;
    const offset = row * dimensions;
    for (let j = 0; j < dimensions; j++) score += matrix[offset + j] * query[j];
    scored.push({ id: ids[row], score });
  }
  scored.sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return scored.slice(0, limit);
}

/** Row of each listing ID, built once per index (the index is replaced, never changed, when vectors are added). */
const rowsByIndex = new WeakMap<VectorIndex, Map<string, number>>();

/** One listing's vector, or null when the index has none for it. */
export function vectorOf(index: VectorIndex, id: string): Float32Array | null {
  let rows = rowsByIndex.get(index);
  if (!rows) {
    rows = new Map(index.ids.map((listingId, row) => [listingId, row]));
    rowsByIndex.set(index, rows);
  }
  const row = rows.get(id);
  return row === undefined ? null : index.matrix.subarray(row * index.dimensions, (row + 1) * index.dimensions);
}

/** Reciprocal Rank Fusion: each list adds 1 / (k + rank) for every id it holds. */
export function fuseRankings(lists: string[][], k = 60): string[] {
  const scores = new Map<string, number>();
  for (const list of lists) {
    list.forEach((id, i) => scores.set(id, (scores.get(id) ?? 0) + 1 / (k + i + 1)));
  }
  return [...scores].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).map(([id]) => id);
}
