// Search by description: the chat's filters pick the candidates, then the
// buyer's `wishes` rank them by meaning. Sensitive wishes are declined before
// anything is saved, queried or sent to the embedding provider.
import { CARD_INDENT, KEEP_CARDS, formatCard, type ListingRow } from "./cards.ts";
import { whyQuote } from "./why-quote.ts";
import { checkedEmbed, type Embedder } from "./embedder.ts";
import { stripContacts } from "./embedding-text.ts";
import type { Outcome, ResolvedFilters } from "./filters.ts";
import { fuseRankings, rankByVector, type VectorIndex } from "./rank.ts";
import { retryInstruction } from "./resolve.ts";
import { saveUpdate, type SearchDeps, type UpdateResult } from "./search.ts";
import { similarRemarks } from "./relevance.ts";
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
/**
 * Keyword hits are merged in (they rescue exact terms like "solar"), but only
 * for listings already among the closest in meaning: on their own, common words
 * like "kitchen" filled the list with poor matches in the quality review.
 */
export const DEFAULT_USE_KEYWORDS = true;
const DEFAULT_TIMEOUT_MS = 10_000;

export type SemanticDeps = SearchDeps & {
  embedder: Embedder;
  /** The loaded listing vectors, or null when there are none yet. */
  vectors: () => VectorIndex | null;
  options?: { minScore?: number; useKeywords?: boolean; timeoutMs?: number };
};

export type SemanticOutcome = "ok" | "no_strong_match" | "no_candidates" | "needs_wishes" | "declined" | "unavailable";

/** `score` is the listing's similarity to the description (higher is closer). */
export type SemanticMatch = { listingId: string; card: string; remarks: string; score: number };

export type SemanticResult = {
  outcome: SemanticOutcome | Exclude<Outcome, "ok" | "needs_confirmation">;
  instruction: string;
  topic?: SensitiveTopic;
  /** A sensitive part of the user's message that was left out of the search; the model declines it first. */
  declinedPart?: SensitiveTopic;
  /** The update step's result when it needs the user (handled like update_search). */
  update?: UpdateResult;
  summary?: string;
  /** The chat's saved filters the search ran within. */
  saved?: ResolvedFilters;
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
  religion: "I can't help with searches based on religion or places of worship. I can search by the home itself: style, size, features and price.",
  income_source: "I can't help with filtering by how a buyer pays, such as Section 8. I can search by the home itself: style, size, features and price.",
};

const ANSWER =
  `Send \`text\` as it is (the numbered cards). ${KEEP_CARDS} Each card's "Why it matched" line is copied from that ` +
  "listing's own description: keep it exactly, and add no other why-sentences. If `text` starts by saying no description clearly " +
  "mentions the wish, keep that line first. Never say a listing has something its card or remarks don't show. If fewer than 5 came " +
  "back, say these were the only strong matches. These are the top matches: if the user asks for more, ask them to describe it " +
  "differently or change a filter.";

const IGNORED =
  "First say in one sentence that you can't match on what to avoid (list `ignored`), and where a filter covers it, " +
  "offer to set it with update_search (no HOA → maxHoa 0; not a condo → excludeTypes). ";

const WHY = "Why it matched: ";

/** Puts the quote right under the card's address line. */
function withWhy(card: string, quote: string | undefined): string {
  if (!quote) return card;
  const [address, ...rest] = card.split("\n");
  return [address, `${CARD_INDENT}${WHY}"${quote}"`, ...rest].join("\n");
}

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

/**
 * Backstop for a mixed message ("a home in Irvine near lots of Christian
 * families"): the search runs on the rest, but the model must still say it
 * can't help with the sensitive part. Checks the user's real message when
 * known, since the model may leave that part out of its own copy.
 */
export function declineFirst(
  realText: string | undefined,
  input: unknown,
  instruction: string | undefined,
): { declinedPart: SensitiveTopic; instruction: string } | null {
  const copy = (input as { text?: unknown } | null)?.text;
  const declinedPart = sensitiveRequest(realText ?? (typeof copy === "string" ? copy : ""));
  if (!declinedPart) return null;
  const then = instruction ? ` Then: ${instruction}` : "";
  return { declinedPart, instruction: `First decline that part in one sentence: "${DECLINE[declinedPart]}"${then}` };
}

export async function semanticSearch(
  deps: SemanticDeps,
  sessionKey: string,
  input: Extraction,
  realText?: string,
): Promise<SemanticResult> {
  const result = await search(deps, sessionKey, input, realText);
  const decline = result.outcome === "declined" ? null : declineFirst(realText, input, result.instruction);
  return decline ? { ...result, ...decline } : result;
}

async function search(deps: SemanticDeps, sessionKey: string, input: Extraction, realText?: string): Promise<SemanticResult> {
  const wishesIn = typeof input?.wishes === "string" ? input.wishes : "";
  const topicIn = sensitiveRequest(wishesIn);
  if (topicIn) return declined(topicIn);

  const update = saveUpdate(deps, sessionKey, input, realText);
  if (update.outcome !== "ok" && update.outcome !== "needs_confirmation") {
    return {
      outcome: update.outcome,
      update,
      summary: update.summary,
      instruction:
        update.outcome === "needs_retry"
          ? retryInstruction("mls_semantic_search", update.issues)
          : "The filters need the user first: handle `update` exactly as an update_search result with this outcome.",
    };
  }
  const { saved, summary } = update;
  // Wishes saved earlier by the filter search are checked too.
  const topicSaved = sensitiveRequest(saved.wishes ?? "");
  if (topicSaved) return declined(topicSaved);

  const { positive, negative } = splitNegations(saved.wishes ?? "");
  const base = { summary, saved, ignored: negative };
  if (!positive) {
    return {
      ...base,
      outcome: "needs_wishes",
      instruction:
        (negative.length ? IGNORED : "") +
        "`wishes` was empty. If the user's message already describes the home (style, feel or features such as " +
        "\"lots of natural light\"), call mls_semantic_search again with the same `attempt` and fields, plus those words in `wishes`. Otherwise ask what " +
        "kind of home they want, in their own words. For filters only, use update_search.",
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
  const nearest = rankByVector(index, query, candidates, POOL);
  const scores = new Map(nearest.map((r) => [r.id, r.score]));
  let order = nearest.filter((r) => r.score >= minScore).map((r) => r.id);
  // Nothing passing the floor means no strong match, whatever the keywords say.
  if (order.length && (deps.options?.useKeywords ?? DEFAULT_USE_KEYWORDS)) {
    const hits = await deps.db.query<{ listing_id: string }>(keywordRanking(saved, positive, POOL));
    order = fuseRankings([order, hits.map((h) => h.listing_id).filter((id) => scores.has(id))]);
  }

  const matches: SemanticMatch[] = [];
  if (order.length) {
    // Extra rows allow for duplicates being dropped.
    const wanted = order.slice(0, SEMANTIC_RESULTS * 3);
    const rows = new Map<string, ListingRow & { L_ListingID: string }>();
    for (const row of await deps.db.query<ListingRow & { L_ListingID: string }>(listingsByIds(wanted))) {
      if (!rows.has(row.L_ListingID)) rows.set(row.L_ListingID, row);
    }
    const shown: string[] = [];
    for (const id of wanted) {
      const row = rows.get(id);
      if (!row) continue;
      const remarks = stripContacts(row.L_Remarks ?? "");
      // The same home listed twice, or a near-copy, is shown once.
      if (shown.some((earlier) => similarRemarks(earlier, remarks))) continue;
      shown.push(remarks);
      matches.push({ listingId: id, card: withWhy(formatCard(row, matches.length + 1), whyQuote(remarks, positive)), remarks: remarks.slice(0, MATCH_REMARKS_CHARS), score: scores.get(id)! });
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
  deps.store.saveShown(sessionKey, matches.map((m, i) => ({ n: i + 1, listingId: m.listingId })));
  return {
    ...base,
    outcome: "ok",
    matchedOn: positive,
    matches,
    text:
      (matches.some((m) => m.card.includes(WHY)) ? "" : `No listing's description clearly mentions "${positive}"; these are the closest:\n\n`) +
      matches.map((m) => m.card).join("\n\n"),
    instruction: (negative.length ? IGNORED : "") + ANSWER,
  };
}
