// Finds the knowledge pieces that answer a question. Field and table names are
// exact words, so a piece named in the question comes first. The rest is
// ranked by keywords (every piece, the handbook's included, since this runs
// locally) and by meaning (vectors: embedded pieces only), joined together.
import type { KnowledgeChunk, KnowledgeSource } from "./knowledge-sources.ts";
import { fuseRankings, rankByVector, type VectorIndex } from "./rank.ts";

export type KnowledgeHit = Pick<KnowledgeChunk, "id" | "source" | "title" | "text"> & { matchedBy: "name" | "search" };

export type KnowledgeBase = {
  chunks: Map<string, KnowledgeChunk>;
  /** Lower-cased name → pieces with that name. */
  names: Map<string, KnowledgeChunk[]>;
  /** Vectors of the embedded pieces; null when there are none (keywords only). */
  index: VectorIndex | null;
  terms: Map<string, Map<string, number>>;
  lengths: Map<string, number>;
  documentFrequency: Map<string, number>;
  averageLength: number;
};

/** For pieces with the same name: our own tables' meaning first, then the documents'. */
const SOURCE_ORDER: KnowledgeSource[] = ["schema", "handbook", "primer", "trestle", "market"];

/** Words the documents use for what people ask in other words. */
const SYNONYMS: [RegExp, string][] = [
  [/\blist[- ]to[- ](close|sale)\b/i, "sale-to-list ratio"],
  [/\bdays on (the )?market\b/i, "DOM"],
];

export type SearchOptions = {
  /** Rank by keywords (BM25). */
  keywords?: boolean;
  /** Rank by meaning, when a query vector is given. */
  vectors?: boolean;
  /** Add the documents' words for the question's synonyms before keyword ranking. */
  synonyms?: boolean;
  /** Return a market summary only when the question names its city. */
  marketNeedsCity?: boolean;
};

/**
 * Chosen on the Week 8 retrieval check (fixtures/knowledge-questions.json):
 * both rankings found the right piece in the top 4 for every question; asking
 * for the city stops market summaries outranking general answers ("sold").
 */
export const DEFAULT_SEARCH: Required<SearchOptions> = { keywords: true, vectors: true, synonyms: true, marketNeedsCity: true };

/** How many candidates each ranking contributes before they are joined. */
const RANKING_DEPTH = 20;

const STOP_WORDS = new Set(
  "a an and are as at be by can do does for from has have how i in is it its me mean means of on or our the this to was what when where which who why with you".split(" "),
);

const words = (text: string) => (text.toLowerCase().match(/[a-z0-9_]+/g) ?? []).filter((w) => !STOP_WORDS.has(w));

/** A word written like a name (Q_Rooms2, ClosePrice, DOM, california_sold), not plain English. */
export const looksLikeName = (word: string) => /_|\d|[a-z][A-Z]|^[A-Z]{2,}$/.test(word);

/** The question with the documents' own words for its synonyms added. */
export function expandQuestion(question: string): string {
  const extra = SYNONYMS.filter(([pattern]) => pattern.test(question)).map(([, words]) => words);
  return [question, ...extra].join(" ");
}

export function buildKnowledgeBase(chunks: KnowledgeChunk[], index: VectorIndex | null): KnowledgeBase {
  const kb: KnowledgeBase = {
    chunks: new Map(chunks.map((c) => [c.id, c])),
    names: new Map(),
    index,
    terms: new Map(),
    lengths: new Map(),
    documentFrequency: new Map(),
    averageLength: 0,
  };
  for (const c of chunks) {
    for (const name of c.names) kb.names.set(name, [...(kb.names.get(name) ?? []), c]);
    const counts = new Map<string, number>();
    const all = words(c.text);
    for (const w of all) counts.set(w, (counts.get(w) ?? 0) + 1);
    for (const w of counts.keys()) kb.documentFrequency.set(w, (kb.documentFrequency.get(w) ?? 0) + 1);
    kb.terms.set(c.id, counts);
    kb.lengths.set(c.id, all.length);
  }
  kb.averageLength = chunks.length ? [...kb.lengths.values()].reduce((a, b) => a + b, 0) / chunks.length : 0;
  return kb;
}

function nameMatches(kb: KnowledgeBase, question: string): KnowledgeChunk[] {
  const tokens = (question.match(/[A-Za-z0-9_.]+/g) ?? []).map((t) => t.replace(/\.+$/, "")).filter(looksLikeName);
  const found = new Map<string, KnowledgeChunk>();
  for (const token of tokens) for (const c of kb.names.get(token.toLowerCase()) ?? []) found.set(c.id, c);
  const rank = (c: KnowledgeChunk) => SOURCE_ORDER.indexOf(c.source);
  return [...found.values()].sort((a, b) => rank(a) - rank(b));
}

/** BM25 over the pieces' words; only pieces sharing a word with the question. */
function keywordRanking(kb: KnowledgeBase, question: string): string[] {
  const k1 = 1.2;
  const b = 0.75;
  const n = kb.chunks.size;
  const query = [...new Set(words(question))];
  const scored: { id: string; score: number }[] = [];
  for (const [id, counts] of kb.terms) {
    let score = 0;
    for (const w of query) {
      const tf = counts.get(w);
      if (!tf) continue;
      const df = kb.documentFrequency.get(w) ?? 0;
      const idf = Math.log(1 + (n - df + 0.5) / (df + 0.5));
      score += (idf * tf * (k1 + 1)) / (tf + k1 * (1 - b + (b * (kb.lengths.get(id) ?? 0)) / (kb.averageLength || 1)));
    }
    if (score > 0) scored.push({ id, score });
  }
  scored.sort((x, y) => y.score - x.score || (x.id < y.id ? -1 : 1));
  return scored.slice(0, RANKING_DEPTH).map((s) => s.id);
}

/**
 * The pieces that best answer `question`: ones it names exactly, then the best
 * of keyword and vector search. `queryVector` is the question embedded with the
 * index's model, or null to search by keywords only.
 */
export function searchKnowledge(
  kb: KnowledgeBase,
  question: string,
  queryVector: Float32Array | null,
  limit = 4,
  options: SearchOptions = {},
): KnowledgeHit[] {
  const settings = { ...DEFAULT_SEARCH, ...options };
  const hit = (c: KnowledgeChunk, matchedBy: KnowledgeHit["matchedBy"]): KnowledgeHit => ({
    id: c.id,
    source: c.source,
    title: c.title,
    text: c.text,
    matchedBy,
  });
  const lower = question.toLowerCase();
  const allowed = (c: KnowledgeChunk) => !settings.marketNeedsCity || c.source !== "market" || c.names.some((city) => lower.includes(city));
  const named = nameMatches(kb, question).filter(allowed);
  const rankings: string[][] = [];
  if (settings.keywords) rankings.push(keywordRanking(kb, settings.synonyms ? expandQuestion(question) : question));
  if (settings.vectors && kb.index && queryVector) rankings.push(rankByVector(kb.index, queryVector, null, RANKING_DEPTH).map((r) => r.id));
  const namedIds = new Set(named.map((c) => c.id));
  const searched = fuseRankings(rankings)
    .filter((id) => !namedIds.has(id))
    .map((id) => kb.chunks.get(id))
    .filter((c): c is KnowledgeChunk => c !== undefined && allowed(c));
  return [...named.map((c) => hit(c, "name")), ...searched.map((c) => hit(c, "search"))].slice(0, limit);
}
