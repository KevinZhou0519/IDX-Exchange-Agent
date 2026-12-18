// Week 8 retrieval check: how often the piece that answers a question is among
// the first k the knowledge search returns.

export type RetrievalCase = { id: string; expected: string[]; got: string[] };
export type RetrievalScore = { hits: number; total: number; rate: number; misses: string[] };

/** A question counts as found when any of its expected pieces is in the first k results. */
export function scoreRetrieval(cases: RetrievalCase[], k: number): RetrievalScore {
  const misses = cases.filter((c) => !c.got.slice(0, k).some((id) => c.expected.includes(id))).map((c) => c.id);
  const hits = cases.length - misses.length;
  return { hits, total: cases.length, rate: cases.length ? hits / cases.length : 0, misses };
}
