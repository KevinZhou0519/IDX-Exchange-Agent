// Week 8: answers knowledge questions ("What does DOM mean?", "What columns are
// in california_sold?") with the pieces of the reference documents that cover
// them. The model writes the answer from those pieces only and names the source.
import { NO_HEADINGS } from "./cards.ts";
import { checkedEmbed, type Embedder } from "./embedder.ts";
import { DEFAULT_SEARCH, looksLikeName, searchKnowledge, type KnowledgeBase } from "./knowledge-search.ts";
import type { KnowledgeSource } from "./knowledge-sources.ts";

export type KnowledgeDeps = {
  /** The pieces and their vectors; null while `corepack pnpm knowledge` has not been run. */
  knowledge: () => KnowledgeBase | null;
  embedder: Embedder;
};

export type KnowledgePiece = { n: number; id: string; source: string; title: string; cite: string; text: string };

export type KnowledgeResult = {
  outcome: "ok" | "not_found" | "needs_retry" | "unavailable";
  pieces: KnowledgePiece[];
  /** Columns named in the question that are in the database but that no document defines. */
  undefinedFields: string[];
  instruction: string;
};

const SOURCE_NAMES: Record<KnowledgeSource, string> = {
  primer: "Real Estate Data Analyst Primer",
  trestle: "Trestle (RESO) field definitions",
  handbook: "IDX Exchange handbook field table",
  schema: "database schema",
  market: "market summary",
};

const PIECES_FOUND = 4;

/** The piece's title without the document name the source label already gives ("Primer §8 …" → "§8 …"). */
function citeTitle(title: string): string {
  return title
    .replace(/^(Primer|Trestle field|Trestle:|Handbook:|Market summary:|Schema of)\s+/, "")
    .replace(/ \(from the database\)$/, "");
}

const ANSWER =
  "Answer the user's question using only the text in `pieces`, in plain words and a few sentences; add nothing from outside them. " +
  "Explain a term the way the pieces do, and when the user's word differs from the documents' (\"list-to-close\" vs \"sale-to-list\"), say they mean the same. " +
  "For a list of columns, give the count and the names as the pieces give them. A market summary is a dated snapshot: say its dates, " +
  "and for current numbers call market_report. Never calculate a number. " +
  'End with one line naming where it came from, e.g. "(Source: Real Estate Data Analyst Primer, §8 Days on Market)", built from each used piece\'s `cite`. ' +
  "These are the closest pieces the documents have: searching again with other words will not find more. " +
  "If they don't explain what the user asked about, say the reference documents don't cover it, and stop: " +
  "never answer from memory or general knowledge, even if you know the answer. " +
  "If your reply also answers other parts of the user's message, give one \"In short:\" line first that covers every part, then the parts in the order the user asked. " +
  NO_HEADINGS;

const NOT_FOUND =
  "Tell the user the reference documents (the Data Analyst Primer, the Trestle field definitions and the database schema) don't cover that. Do not answer from memory.";

const RETRY = 'Call mls_knowledge again with `question`: the user\'s question in their own words, e.g. {"question": "What does DOM mean?"}.';

const UNAVAILABLE = "Tell the user the reference documents are not available right now and to try again later. Do not answer from memory.";

/** Column names (as the database spells them) listed in the schema pieces. */
function schemaColumns(kb: KnowledgeBase): Map<string, string> {
  const columns = new Map<string, string>();
  for (const c of kb.chunks.values()) {
    if (c.source !== "schema") continue;
    for (const [, name] of c.text.matchAll(/([A-Za-z_][A-Za-z0-9_]*) \([a-z]+\)/g)) columns.set(name.toLowerCase(), name);
  }
  return columns;
}

/** Name-like words of the question that are database columns with no handbook or Trestle definition. */
function undefinedFields(kb: KnowledgeBase, question: string): string[] {
  const columns = schemaColumns(kb);
  const found = new Set<string>();
  for (const token of question.match(/[A-Za-z0-9_]+/g) ?? []) {
    const column = columns.get(token.toLowerCase());
    if (!column || !looksLikeName(token)) continue;
    const defined = (kb.names.get(token.toLowerCase()) ?? []).some((c) => c.source === "handbook" || c.source === "trestle");
    if (!defined) found.add(column);
  }
  return [...found];
}

export async function knowledgeAnswer(deps: KnowledgeDeps, input: unknown): Promise<KnowledgeResult> {
  const empty = (outcome: KnowledgeResult["outcome"], instruction: string): KnowledgeResult => ({ outcome, pieces: [], undefinedFields: [], instruction });
  const question = (input as { question?: unknown } | null | undefined)?.question;
  if (typeof input !== "object" || typeof question !== "string" || !question.trim()) return empty("needs_retry", RETRY);
  const kb = deps.knowledge();
  if (!kb) return empty("unavailable", UNAVAILABLE);

  let vector: Float32Array | null = null;
  if (kb.index) {
    try {
      [vector] = await checkedEmbed(deps.embedder, [question], "query");
    } catch (error) {
      // Keywords and exact names still work; the cause stays in the gateway log.
      console.error("[idx-agent] knowledge: question not embedded, searching by keywords:", error);
    }
  }
  const pieces = searchKnowledge(kb, question, vector, PIECES_FOUND, DEFAULT_SEARCH).map((hit, i) => ({
    n: i + 1,
    id: hit.id,
    source: SOURCE_NAMES[hit.source],
    title: hit.title,
    cite: `${SOURCE_NAMES[hit.source]}, ${citeTitle(hit.title)}`,
    text: hit.text,
  }));
  if (!pieces.length) return empty("not_found", NOT_FOUND);
  const missing = undefinedFields(kb, question);
  const notDefined = missing.length
    ? ` ${missing.join(", ")}: the column exists in the database, but no document defines it. Say exactly that and never guess what it holds.`
    : "";
  return { outcome: "ok", pieces, undefinedFields: missing, instruction: ANSWER + notDefined };
}
