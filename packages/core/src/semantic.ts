// Search by description: the chat's filters pick the candidates, then the
// buyer's `wishes` rank them by meaning. Sensitive wishes are declined before
// anything is saved, queried or sent to the embedding provider.
import { formatCard, type ListingRow } from "./cards.ts";
import { checkedEmbed, type Embedder } from "./embedder.ts";
import { stripContacts } from "./embedding-text.ts";
import type { Outcome } from "./filters.ts";
import { fuseRankings, rankByVector, type VectorIndex } from "./rank.ts";
import { saveUpdate, type SearchDeps, type UpdateResult } from "./search.ts";
import { candidateIds, keywordRanking, listingsByIds } from "./sql.ts";
import { sensitiveRequest, splitNegations, type SensitiveTopic } from "./wishes-text.ts";
import type { Extraction } from "./filters.ts";

export const SEMANTIC_RESULTS = 5;
/** How many ranked listings each method contributes before fusion and de-duplication. */
const POOL = 50;
/** Remarks given to the model per match, for its "why it matched" line. */
export const MATCH_REMARKS_CHARS = 600;
/**
 * Chosen on the Week 6 test set (gemini-embedding-001, 768 numbers): it keeps
 * nearly every listing marked as fitting and drops clearly unrelated ones.
 * Fitting and non-fitting scores overlap, so it can't do more than that.
 */
export const DEFAULT_MIN_SCORE = 0.6;
/** Merging keyword hits tied on average and avoided the worst misses (exact terms like "solar"). */
export const DEFAULT_USE_KEYWORDS = true;
const DEFAULT_TIMEOUT_MS = 10_000;

export type SemanticDeps = SearchDeps & {
  embedder: Embedder;
  /** The loaded listing vectors, or null when there are none yet. */
  vectors: () => VectorIndex | null;
  options?: { minScore?: number; useKeywords?: boolean; timeoutMs?: number };
};

export type SemanticOutcome = "ok" | "no_strong_match" | "no_candidates" | "needs_wishes" | "declined" | "unavailable";

/** `score` is null for a listing only the keyword search found. */
export type SemanticMatch = { listingId: string; card: string; remarks: string; score: number | null };

export type SemanticResult = {
  outcome: SemanticOutcome | Exclude<Outcome, "ok" | "needs_confirmation">;
  instruction: string;
  topic?: SensitiveTopic;
  /** The update step's result when it needs the user (handled like update_search). */
  update?: UpdateResult;
  summary?: string;
  /** The positive part of the wishes that was matched. */
  matchedOn?: string;
  /** Negative wishes set aside, since descriptions can't match "no" or "not". */
  ignored?: string[];
  matches?: SemanticMatch[];
  /** The cards, numbered, ready to send. */
  text?: string;
};

const DECLINE: Record<SensitiveTopic, string> = {
  who_lives: "I can't help with who lives in an area. I can search by the home itself: style, size, features and price.",
  safety: "I can't help with how safe an area is. I can search by the home itself: style, size, features and price.",
  religion: "I can't search by religion or places of worship. I can search by the home itself: style, size, features and price.",
  income_source: "I can't filter by how a buyer pays, such as Section 8. I can search by the home itself: style, size, features and price.",
};

const ANSWER =
  "Send `text` as it is (the numbered cards). After each card add one line: Why it matched: \"<a short phrase copied " +
  "exactly from that listing's `remarks`>\" that relates to `matchedOn`. Never quote remarks about who lives nearby, " +
  "families or kids, safety, schools or places of worship: pick another phrase, or leave the line out. Never say a " +
  "listing has something its card or remarks don't show. If fewer than 5 came back, say these were the only strong " +
  "matches. These are the top matches: if the user asks for more, ask them to describe it differently or change a filter.";

const IGNORED =
  "First say in one sentence that you can't match on what to avoid (list `ignored`), and where a filter covers it, " +
  "offer to set it with update_search (no HOA → maxHoa 0; not a condo → excludeTypes). ";

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timed out after ${ms} ms`)), ms);
    promise.then(
      (value) => (clearTimeout(timer), resolve(value)),
      (error) => (clearTimeout(timer), reject(error)),
    );
  });
}

const declined = (topic: SensitiveTopic): SemanticResult => ({
  outcome: "declined",
  topic,
  instruction: `Decline in one sentence: "${DECLINE[topic]}" Nothing was searched.`,
});

export async function semanticSearch(
  deps: SemanticDeps,
  sessionKey: string,
  input: Extraction,
  realText?: string,
): Promise<SemanticResult> {
  const wishesIn = typeof input?.wishes === "string" ? input.wishes : "";
  const topicIn = sensitiveRequest(wishesIn);
  if (topicIn) return declined(topicIn);

  const update = saveUpdate(deps, sessionKey, input, realText);
  if (update.outcome !== "ok" && update.outcome !== "needs_confirmation") {
    return {
      outcome: update.outcome,
      update,
      summary: update.summary,
      instruction: "The filters need the user first: handle `update` exactly as an update_search result with this outcome.",
    };
  }
  const { saved, summary } = update;
  // Wishes saved earlier by the filter search are checked too.
  const topicSaved = sensitiveRequest(saved.wishes ?? "");
  if (topicSaved) return declined(topicSaved);

  const { positive, negative } = splitNegations(saved.wishes ?? "");
  const base = { summary, ignored: negative };
  if (!positive) {
    return {
      ...base,
      outcome: "needs_wishes",
      instruction:
        (negative.length ? IGNORED : "") +
        "Ask what kind of home they want, in their own words (style, feel, features). For filters only, use update_search.",
    };
  }

  const index = deps.vectors();
  const { embedder } = deps;
  if (!index || index.model !== embedder.model || index.dimensions !== embedder.dimensions) {
    return { ...base, outcome: "unavailable", instruction: "Search by description isn't available right now. Offer to search with filters (update_search) instead." };
  }

  const candidateQuery = candidateIds(saved);
  const candidates = candidateQuery
    ? new Set((await deps.db.query<{ listing_id: string }>(candidateQuery)).map((r) => r.listing_id))
    : null;
  if (candidates && candidates.size === 0) {
    return { ...base, outcome: "no_candidates", instruction: `No listings match the current filters (${summary}). Offer to loosen one.` };
  }

  let query: Float32Array;
  try {
    [query] = await withTimeout(checkedEmbed(embedder, [positive], "query"), deps.options?.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  } catch {
    return { ...base, outcome: "unavailable", instruction: "Search by description isn't available right now. Offer to search with filters (update_search) instead." };
  }

  const minScore = deps.options?.minScore ?? DEFAULT_MIN_SCORE;
  const ranked = rankByVector(index, query, candidates, POOL).filter((r) => r.score >= minScore);
  const scores = new Map(ranked.map((r) => [r.id, r.score]));
  let order = ranked.map((r) => r.id);
  if (deps.options?.useKeywords ?? DEFAULT_USE_KEYWORDS) {
    const hits = await deps.db.query<{ listing_id: string }>(keywordRanking(saved, positive, POOL));
    order = fuseRankings([order, hits.map((h) => h.listing_id)]);
  }

  const matches: SemanticMatch[] = [];
  if (order.length) {
    // Extra rows allow for duplicates being dropped.
    const wanted = order.slice(0, SEMANTIC_RESULTS * 3);
    const rows = new Map<string, ListingRow & { L_ListingID: string }>();
    for (const row of await deps.db.query<ListingRow & { L_ListingID: string }>(listingsByIds(wanted))) {
      if (!rows.has(row.L_ListingID)) rows.set(row.L_ListingID, row);
    }
    const seenRemarks = new Set<string>();
    for (const id of wanted) {
      const row = rows.get(id);
      if (!row) continue;
      const remarks = stripContacts(row.L_Remarks ?? "");
      const key = remarks.toLowerCase();
      if (seenRemarks.has(key)) continue;
      seenRemarks.add(key);
      matches.push({ listingId: id, card: formatCard(row, matches.length + 1), remarks: remarks.slice(0, MATCH_REMARKS_CHARS), score: scores.get(id) ?? null });
      if (matches.length === SEMANTIC_RESULTS) break;
    }
  }
  if (!matches.length) {
    return {
      ...base,
      matchedOn: positive,
      outcome: "no_strong_match",
      instruction:
        (negative.length ? IGNORED : "") +
        `No listing is a close match for "${positive}" with these filters (${summary}). Say so, and offer to describe it differently or loosen a filter.`,
    };
  }
  return {
    ...base,
    outcome: "ok",
    matchedOn: positive,
    matches,
    text: matches.map((m) => m.card).join("\n\n"),
    instruction: (negative.length ? IGNORED : "") + ANSWER,
  };
}
