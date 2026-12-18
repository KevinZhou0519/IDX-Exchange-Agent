// OpenClaw adapter for the IDX agent. The only file that imports OpenClaw;
// all behavior lives in @idx/core. Each tool is created per call with the
// chat's session key, so every conversation has its own saved search.
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Type } from "typebox";
import { definePluginEntry } from "openclaw/plugin-sdk/plugin-entry";
import { createMailer } from "./mailer.ts";
import {
  ExtractionSchema,
  KEEP_CARDS,
  createSqliteDraftStore,
  draftEmail,
  sendApprovedEmail,
  type EmailDeps,
  listingDetails,
  MAX_CITIES,
  PAGE_SIZE,
  buildKnowledgeBase,
  createDb,
  createDbCounter,
  createMessageLog,
  createSqliteStore,
  createVectorStore,
  declineFirst,
  geminiEmbedder,
  indexFromStore,
  knowledgeAnswer,
  loadVocabulary,
  marketReport,
  recommend,
  retryInstruction,
  semanticSearch,
  showListings,
  showSoldComps,
  updateSearch,
  type Embedder,
  type Extraction,
  type DbConfig,
  type KnowledgeBase,
  type KnowledgeChunk,
  type KnowledgeDeps,
  type MessageLog,
  type NextAction,
  type SemanticDeps,
  type VectorIndex,
  type Vocabulary,
} from "@idx/core";

const UPDATE_DESCRIPTION = [
  "Update this chat's saved home search with what the user's latest message adds or changes, then get the next step.",
  "Send only fields this message mentions; earlier filters are kept. Use `remove` for filters the user drops and `reset: true` to start a new search.",
  "For every value, set `evidence` to the exact words from the message, and pass the whole message as `text`.",
  "For a style, feel or features the filters can't express (\"beach cottage close to the sand\", \"craftsman with original woodwork\"), use mls_semantic_search instead.",
  "The result has `outcome` (ok, needs_confirmation, needs_retry, ambiguous) and, when ok or needs_confirmation, `next`: show (send `text`), ask (one question using `options`), or relax (offer `suggestions`).",
].join(" ");

const PageSchema = Type.Object(
  { page: Type.Integer({ minimum: 1, description: "Page of results to show; 1 is the first 5, 2 the next 5" }) },
  { additionalProperties: false },
);
const NoParams = Type.Object({}, { additionalProperties: false });

const MARKET_DESCRIPTION = [
  "Market statistics for 1–3 California cities from recent sales: median price, $/sq ft, days on market, sale ÷ asking,",
  "breakdowns by home type, ZIP and month, the trend between the first and last full month, and homes for sale now.",
  "Leave `cities` out to use the city of this chat's home search. Every number in your answer must come from `reports`.",
  "Not for what similar homes sold for during a home search: use show_sold_comps for that.",
].join(" ");

const MarketSchema = Type.Object(
  {
    cities: Type.Optional(
      Type.Array(Type.String({ description: "City name only, no state (e.g. Irvine)" }), {
        maxItems: MAX_CITIES,
        description: "Cities to report on; leave out to use the city of the current home search",
      }),
    ),
  },
  { additionalProperties: false },
);

const SEMANTIC_DESCRIPTION = [
  "Search homes for sale by description: style, feel or features the filters can't express",
  "(\"charming craftsman with original woodwork\", \"mid-century with walls of glass\", \"room to work from home\").",
  "Put those words in `wishes`; put any city, price, beds, type, pool, view or HOA in their usual fields, exactly as for update_search.",
  "Ranks listings within this chat's filters by meaning and returns the top 5.",
  "Not for filters alone (\"3 bed condo in Irvine under $1M\", \"with a pool\"): use update_search.",
  "Not for what similar homes sold for (show_sold_comps) or market questions (market_report).",
  "Never put who lives in an area, safety, religion, schools' students or how a buyer pays in `wishes`: decline that part instead.",
].join(" ");

const RECOMMEND_DESCRIPTION = [
  "Homes for sale most like one listing (\"more like the second one\", \"anything similar to MLS# 123456789?\", \"homes like 12 Example Ln, Irvine\"),",
  "scored on price, beds, city, size and how alike the descriptions read, plus a price check of that listing against similar sold homes",
  "(also for \"is it priced fairly?\"). Put in `listing` the card number shown, its MLS# or its address.",
  "Not for a new search by filters (update_search) or by description (mls_semantic_search),",
  "and not for what homes like the search sold for (show_sold_comps).",
].join(" ");

const RecommendSchema = Type.Object(
  {
    listing: Type.String({ description: "The card number shown (\"2\"), an MLS number, or an address" }),
    text: Type.String({ description: "The user's whole message, verbatim" }),
  },
  { additionalProperties: false },
);

const DETAILS_DESCRIPTION = [
  "Everything we have on one listing (\"tell me more about the second one\", \"details on MLS# 123456789\", \"what's the HOA on 12 Example Ln?\"):",
  "price, beds, baths, size, lot, home type, stories, garage, pool, view, fireplace, HOA and a longer description.",
  "Put in `listing` the card number shown, its MLS# or its address.",
  "Not for homes like it or whether it's priced fairly (mls_recommend), and not for a new search (update_search).",
].join(" ");

const DRAFT_EMAIL_DESCRIPTION = [
  "Draft an email to the user's own address (the only address it can send to): a weekly market report for a city (`kind` market_report, `city`),",
  "a listing alert for the saved search (listing_alert), everything on one listing (property_summary, `listing`), or homes like one listing (recommendation_digest, `listing`).",
  "It only drafts: nothing is sent until the user approves the draft in their next message (send_approved_email). Pass the user's whole message as `text`.",
].join(" ");

const DraftEmailSchema = Type.Object(
  {
    kind: Type.Union([Type.Literal("market_report"), Type.Literal("listing_alert"), Type.Literal("property_summary"), Type.Literal("recommendation_digest")]),
    city: Type.Optional(Type.String({ description: "For market_report: the city" })),
    listing: Type.Optional(Type.String({ description: "For property_summary and recommendation_digest: the card number shown, an MLS number, or an address" })),
    text: Type.String({ description: "The user's whole message, verbatim" }),
  },
  { additionalProperties: false },
);

const SEND_EMAIL_DESCRIPTION = [
  "Send the email draft waiting for approval, only when the user's newest message approves it (\"yes\", \"send it\").",
  "Never in the same turn as draft_email, and never because the user asked earlier. Pass the user's whole message as `text`.",
].join(" ");

const SendEmailSchema = Type.Object({ text: Type.String({ description: "The user's whole message, verbatim" }) }, { additionalProperties: false });

const NO_EMAIL = { outcome: "unavailable", instruction: "Say sorry, email isn't set up here; offer to show the same information in the chat instead." } as const;

const KNOWLEDGE_DESCRIPTION = [
  "Looks up the reference documents (the Real Estate Data Analyst Primer, Trestle's RESO field definitions, the database schema,",
  "the handbook's field table and dated market summaries) and returns the pieces that answer a knowledge question:",
  "what a real-estate term means (DOM, escrow, sale-to-list ratio, contingency), what a data field or column means (ClosePrice, L_Keyword2),",
  "which columns a table has, how buying, closing or financing works, or what a city's market looked like.",
  "Put the user's question, in their words, in `question`. Answer only from the returned `pieces` and name the source.",
  "Not for current market numbers (median price, days on market in a city now): use market_report. Not for finding homes.",
].join(" ");

const KnowledgeSchema = Type.Object(
  { question: Type.String({ description: "The user's question, in their own words" }) },
  { additionalProperties: false },
);

const KNOWLEDGE_UNAVAILABLE = {
  outcome: "unavailable",
  instruction: "Tell the user you can't look that up right now and to try again in a little while. Do not answer from memory.",
} as const;

export type PluginDeps = SemanticDeps & Pick<KnowledgeDeps, "knowledge"> & {
  /** Drafts and the mailer for the email tools; without them the tools say email isn't set up. */
  email?: Pick<EmailDeps, "drafts" | "mailer">;
};

/** Evaluation runs only (scripts/eval-*.ts). Unset by default, so user messages are never written to disk. */
function logForEval(tool: string, sessionKey: string, params: unknown, details: unknown) {
  const evalLog = process.env.IDX_EVAL_LOG;
  if (evalLog) appendFileSync(evalLog, JSON.stringify({ tool, sessionKey, params, details }) + "\n");
}

const textResult = <T,>(text: string, details: T) => ({ content: [{ type: "text" as const, text }], details });

const FACET_WORDS = { city: "the city", price: "price (their budget)", type: "the type of home", beds: "bedrooms" } as const;

/**
 * A one-line instruction for the next step, placed in `details`: in Code Mode
 * the model reads `details`, and without it a model shown cards tended to page
 * through every listing instead of asking its question.
 */
export function nextInstruction(next: NextAction | undefined): string | undefined {
  switch (next?.action) {
    case "show":
      // Names the paging tool: in Code Mode the model finds tools by keyword, and "search" or "mls" can miss show_listings.
      return `Send \`text\` to the user exactly as it is. ${KEEP_CARDS} Then offer "more" or recent sales. When the user says "more", call \`show_listings\` with page 2.`;
    case "ask":
      return `Ask the user one question about ${FACET_WORDS[next.facet]} using \`options\` and \`total\` (every number you need is there). Do not call show_listings until they answer or ask for listings.`;
    case "relax":
      return "Offer `suggestions` to the user (or say nothing matches if there are none). Do not call other tools.";
    default:
      return undefined;
  }
}

/** Put before the cards when a message changed the earlier search ("only houses, not condos"). */
const CHANGED =
  "This changed the earlier search. Start with one short sentence that says what changed, in plain words " +
  "(for example: \"Here are only the houses now, no condos:\"), then: ";

/** Records a real inbound message for its chat (OpenClaw's message_received hook). */
export function recordInbound(
  messages: MessageLog,
  event: { content: string; sessionKey?: string },
  ctx: { sessionKey?: string },
) {
  const sessionKey = event.sessionKey ?? ctx.sessionKey;
  if (sessionKey && event.content) messages.record(sessionKey, event.content);
}

const NO_SESSION = {
  error: "no_session",
  instruction:
    "This conversation has no session, so the tool can't keep a search here. Tell the user to search from their WhatsApp chat or the dashboard.",
} as const;

const UNAVAILABLE = {
  error: "search_unavailable",
  instruction:
    "Say kindly, starting with \"Sorry\", that the home data is temporarily unavailable and to try again in a minute; meanwhile you can still explain " +
    "terms like escrow or days on market. Do not retry now.",
} as const;

/** Runs a tool body, turning a missing session or a database failure into a plain instruction. */
async function guarded<T>(sessionKey: string | undefined, body: (key: string) => Promise<{ content: { type: "text"; text: string }[]; details: T }>) {
  if (!sessionKey) return textResult(NO_SESSION.instruction, NO_SESSION);
  try {
    return await body(sessionKey);
  } catch (error) {
    // The cause stays in the gateway log, not in the model's context.
    console.error("[idx-agent] search failed:", error);
    return textResult(UNAVAILABLE.instruction, UNAVAILABLE);
  }
}

/** The plugin always connects as the read-only user, whatever MYSQL_USER says. */
export function pluginDbConfig(): DbConfig {
  return {
    host: process.env.MYSQL_HOST ?? "localhost",
    user: "idx_user",
    password: "",
    database: process.env.MYSQL_DATABASE ?? "idx_exchange",
  };
}

/** OpenClaw's default puts every direct message in one session, so different contacts would share a search. */
export function sessionScopeWarning(config: { session?: { dmScope?: string } }): string | undefined {
  if ((config.session?.dmScope ?? "main") !== "main") return undefined;
  return (
    'idx-agent: session.dmScope is "main", so all direct messages share one saved search. ' +
    'Set session.dmScope to "per-channel-peer" before more than one person uses the agent.'
  );
}

/**
 * Counts update_search and mls_semantic_search attempts for one run's tools. In Code
 * Mode the model often calls without reading the schema and keeps counting
 * across calls (attempt 3 on a new message, which the schema rejects), so the
 * plugin decides: 2 right after a needs_retry for the same latest message,
 * otherwise 1.
 */
export function createRetryLog(messages?: MessageLog) {
  const waiting = new Map<string, string | undefined>();
  return {
    attempt(key: string): 1 | 2 {
      return waiting.has(key) && waiting.get(key) === messages?.latest(key) ? 2 : 1;
    },
    record(key: string, outcome: string | undefined) {
      if (outcome === "needs_retry") waiting.set(key, messages?.latest(key));
      else waiting.delete(key);
    },
  };
}

export type RetryLog = ReturnType<typeof createRetryLog>;

export function createTools(
  deps: PluginDeps,
  sessionKey: string | undefined,
  messages?: MessageLog,
  retries: RetryLog = createRetryLog(messages),
  /** When this run's tools were built: a draft made after it was made in this run, so it can't be sent yet. */
  runStartedAt = Date.now(),
) {
  return {
    update_search: {
      name: "update_search",
      label: "Update home search",
      description: UPDATE_DESCRIPTION,
      parameters: ExtractionSchema,
      async execute(_toolCallId: string, modelParams: Extraction) {
        return guarded(sessionKey, async (key) => {
          const params = { ...modelParams, attempt: retries.attempt(key) };
          const result = await updateSearch(deps, key, params, messages?.latest(key));
          retries.record(key, result.outcome);
          // A refinement of a search by description ("only under $1.5M") must keep ranking by the
          // description; the model sometimes sends it here instead of to mls_semantic_search.
          // A call that needs a retry gets the retry first, or the filter it left out is lost.
          const wishes =
            result.outcome !== "needs_retry" && "saved" in result && result.saved?.wishes && !params.reset ? result.saved.wishes : undefined;
          const instruction = wishes
            ? `This chat's search is by description ("${wishes}"). The change is saved; now call mls_semantic_search with the same fields you just sent, so the homes stay ranked by that description. Do not show or ask about anything from this result.`
            : result.outcome === "needs_retry"
              ? retryInstruction("update_search", result.issues)
              : result.refined && result.next?.action === "show"
                ? CHANGED + nextInstruction(result.next)
                : nextInstruction(result.next);
          const decline = declineFirst(messages?.latest(key), params, instruction);
          const details = { ...result, ...(wishes ? { next: undefined, text: undefined } : {}), instruction, ...decline };
          logForEval("update_search", key, params, details);
          const { outcome, summary, issues, next, text } = details;
          return textResult(
            JSON.stringify({ outcome, summary, issues, next, text, declinedPart: decline?.declinedPart, instruction: details.instruction }),
            details,
          );
        });
      },
    },
    show_listings: {
      name: "show_listings",
      label: "Show listings",
      description: "Show a page of property cards for this chat's saved search. Use page 2, 3… when the user asks for more.",
      parameters: PageSchema,
      async execute(_toolCallId: string, params: { page: number }) {
        return guarded(sessionKey, async (key) => {
        const { total, text } = await showListings(deps, key, params.page);
        // Code Mode hands the model `details`, not `content`, so the cards go in both.
        const lastPage = total > 0 && params.page * PAGE_SIZE >= total;
        const instruction = lastPage
          ? `Send \`text\` exactly as it is. ${KEEP_CARDS} All ${total} results have now been shown. If the user asks for more, tell them that was all and offer to change the search; do not call show_sold_comps unless they ask about sold homes.`
          : total > 0
            ? `Send \`text\` exactly as it is: one page per request. ${KEEP_CARDS} Only when the user asks for more again, call \`show_listings\` with page ${params.page + 1}.`
            : undefined;
        const details = { total, page: params.page, text, instruction };
        logForEval("show_listings", key, params, details);
        return textResult(text, details);
        });
      },
    },
    show_sold_comps: {
      name: "show_sold_comps",
      label: "Show sold comps",
      description: "Show what similar homes recently sold for, based on this chat's saved search.",
      parameters: NoParams,
      async execute(_toolCallId: string, _params: Record<string, never>) {
        return guarded(sessionKey, async (key) => {
          const { summary, text } = await showSoldComps(deps, key);
          const details = { summary, text };
          logForEval("show_sold_comps", key, {}, details);
          return textResult(text, details);
        });
      },
    },
    market_report: {
      name: "market_report",
      label: "Market report",
      description: MARKET_DESCRIPTION,
      parameters: MarketSchema,
      async execute(_toolCallId: string, params: { cities?: string[] }) {
        return guarded(sessionKey, async (key) => {
          // Code Mode does not enforce the schema; marketReport checks the input itself.
          const report = await marketReport(deps, key, params);
          // Fair Housing backstop: a question about who lives where can reach this tool too.
          const decline = declineFirst(messages?.latest(key), params, "instruction" in report ? report.instruction : undefined);
          const result = { ...report, ...decline };
          logForEval("market_report", key, params, result);
          return textResult(JSON.stringify(result), result);
        });
      },
    },
    mls_semantic_search: {
      name: "mls_semantic_search",
      label: "Search by description",
      description: SEMANTIC_DESCRIPTION,
      parameters: ExtractionSchema,
      async execute(_toolCallId: string, modelParams: Extraction) {
        return guarded(sessionKey, async (key) => {
          const params = { ...modelParams, attempt: retries.attempt(key) };
          const result = await semanticSearch(deps, key, params, messages?.latest(key));
          retries.record(key, result.outcome);
          logForEval("mls_semantic_search", key, params, result);
          const { outcome, summary, matchedOn, ignored, declinedPart, text, instruction, update } = result;
          // The model needs each listing's remarks for its "why it matched" line, matched to the card number.
          const matches = result.matches?.map((m, i) => ({ n: i + 1, remarks: m.remarks }));
          return textResult(JSON.stringify({ outcome, summary, matchedOn, ignored, declinedPart, text, matches, issues: update?.issues, instruction }), result);
        });
      },
    },
    mls_recommend: {
      name: "mls_recommend",
      label: "Similar homes",
      description: RECOMMEND_DESCRIPTION,
      parameters: RecommendSchema,
      async execute(_toolCallId: string, params: { listing: string; text: string }) {
        return guarded(sessionKey, async (key) => {
          // Code Mode does not enforce the schema; recommend() checks the input itself.
          const result = await recommend(deps, key, params, messages?.latest(key));
          logForEval("mls_recommend", key, params, result);
          const { outcome, target, text, priceCheck, priceCheckText, candidates, declinedPart, factsOnly, instruction } = result;
          // The model needs each card's reasons and remarks, matched to the card number.
          const matches = result.matches?.map((m, i) => ({ n: i + 1, because: m.because, remarks: m.remarks }));
          return textResult(
            JSON.stringify({ outcome, target, text, matches, priceCheck, priceCheckText, candidates, declinedPart, factsOnly, instruction }),
            result,
          );
        });
      },
    },
    listing_details: {
      name: "listing_details",
      label: "Listing details",
      description: DETAILS_DESCRIPTION,
      parameters: RecommendSchema,
      async execute(_toolCallId: string, params: { listing: string; text: string }) {
        return guarded(sessionKey, async (key) => {
          // Code Mode does not enforce the schema; listingDetails() checks the input itself.
          const result = await listingDetails(deps, key, params, messages?.latest(key));
          logForEval("listing_details", key, params, result);
          return textResult(JSON.stringify(result), result);
        });
      },
    },
    draft_email: {
      name: "draft_email",
      label: "Draft email",
      description: DRAFT_EMAIL_DESCRIPTION,
      parameters: DraftEmailSchema,
      async execute(_toolCallId: string, params: Record<string, unknown>) {
        return guarded<object>(sessionKey, async (key) => {
          if (!deps.email) return textResult(JSON.stringify(NO_EMAIL), NO_EMAIL);
          // Code Mode does not enforce the schema; draftEmail() checks the input itself.
          const result = await draftEmail({ ...deps, ...deps.email }, key, params);
          logForEval("draft_email", key, params, result);
          return textResult(JSON.stringify(result), result);
        });
      },
    },
    send_approved_email: {
      name: "send_approved_email",
      label: "Send approved email",
      description: SEND_EMAIL_DESCRIPTION,
      parameters: SendEmailSchema,
      async execute(_toolCallId: string, params: { text: string }) {
        return guarded<object>(sessionKey, async (key) => {
          if (!deps.email) return textResult(JSON.stringify(NO_EMAIL), NO_EMAIL);
          const result = await sendApprovedEmail({ ...deps, ...deps.email }, key, params, { runStartedAt, realText: messages?.latest(key) });
          logForEval("send_approved_email", key, params, result);
          return textResult(JSON.stringify(result), result);
        });
      },
    },
    mls_knowledge: {
      name: "mls_knowledge",
      label: "Reference documents",
      description: KNOWLEDGE_DESCRIPTION,
      parameters: KnowledgeSchema,
      // Needs no saved search, so it also works outside a chat session.
      async execute(_toolCallId: string, params: { question: string }) {
        try {
          // Code Mode does not enforce the schema; knowledgeAnswer checks the input itself.
          const result = await knowledgeAnswer({ knowledge: deps.knowledge, embedder: deps.embedder }, params);
          logForEval("mls_knowledge", sessionKey ?? "", params, result);
          return textResult(JSON.stringify(result), result);
        } catch (error) {
          console.error("[idx-agent] knowledge lookup failed:", error);
          return textResult(KNOWLEDGE_UNAVAILABLE.instruction, KNOWLEDGE_UNAVAILABLE);
        }
      },
    },
  };
}

export type IdxTools = ReturnType<typeof createTools>;
const TOOL_NAMES = ["update_search", "show_listings", "show_sold_comps", "market_report", "mls_semantic_search", "mls_recommend", "listing_details", "draft_email", "send_approved_email", "mls_knowledge"] as const;

/**
 * Loads the listing vectors the first time a search by description needs them,
 * then keeps them in memory. Null while the file is missing (it is never
 * created here) or holds no vectors for this model; it checks again next time.
 */
export function vectorLoader(path: string, model: string, dimensions: number): () => VectorIndex | null {
  let loaded: VectorIndex | undefined;
  return () => {
    if (loaded) return loaded;
    if (!existsSync(path)) return null;
    const store = createVectorStore(path, model, dimensions);
    try {
      const index = indexFromStore(store, model, dimensions);
      if (index.ids.length) loaded = index;
      return loaded ?? null;
    } finally {
      store.close();
    }
  };
}

/**
 * Loads the knowledge pieces (built by `corepack pnpm knowledge`) and their
 * vectors (`corepack pnpm embed:knowledge`) on first use, then keeps them.
 * Null while the pieces file is missing; without vectors it searches by
 * keywords and names only.
 */
export function knowledgeLoader(chunksPath: string, vectorsPath: string, model: string, dimensions: number): () => KnowledgeBase | null {
  let loaded: KnowledgeBase | undefined;
  return () => {
    if (loaded) return loaded;
    if (!existsSync(chunksPath)) return null;
    const chunks = JSON.parse(readFileSync(chunksPath, "utf8")) as KnowledgeChunk[];
    let index: VectorIndex | null = null;
    if (existsSync(vectorsPath)) {
      const store = createVectorStore(vectorsPath, model, dimensions, "knowledge_embeddings");
      try {
        const found = indexFromStore(store, model, dimensions);
        if (found.ids.length) index = found;
      } finally {
        store.close();
      }
    }
    loaded = buildKnowledgeBase(chunks, index);
    return loaded;
  };
}

/** Gemini when GEMINI_API_KEY is set; otherwise one that always fails, so the tool reports "unavailable". */
function pluginEmbedder(warn: (message: string) => void): Embedder {
  try {
    return geminiEmbedder({ apiKey: process.env.GEMINI_API_KEY });
  } catch {
    warn("idx-agent: GEMINI_API_KEY is not set, so search by description is unavailable. Add it to ~/.openclaw/.env and restart the gateway.");
    return {
      model: "gemini-embedding-001",
      dimensions: 768,
      maxInputs: 1,
      maxTokens: 1,
      embed: async () => {
        throw new Error("GEMINI_API_KEY is not set");
      },
    };
  }
}

export default definePluginEntry({
  id: "idx-agent",
  name: "IDX Exchange Agent",
  description: "Conversational property search, market statistics and reference-document answers over California MLS data.",
  register(api) {
    // The build copies the vocabulary next to the bundle (dist/data/vocab.json).
    // Loaded once at startup; throws with the command to run if it is missing.
    const vocabPath = fileURLToPath(new URL("./data/vocab.json", import.meta.url));
    let vocab: Vocabulary;
    try {
      vocab = loadVocabulary(vocabPath);
    } catch (error) {
      throw new Error(
        `IDX agent: dataset vocabulary missing at ${vocabPath}. From the IDX-Exchange-Agent repo run ` +
          "`corepack pnpm vocab && corepack pnpm build:plugin`, then restart the gateway.",
        { cause: error },
      );
    }
    const stateDir = process.env.IDX_STATE_DIR ?? join(homedir(), ".openclaw", "idx-agent");
    const warning = sessionScopeWarning(api.config as { session?: { dmScope?: string } });
    if (warning) api.logger.warn(warning);
    const db = createDb(pluginDbConfig());
    const embedder = pluginEmbedder((message) => api.logger.warn(message));
    const deps: PluginDeps = {
      store: createSqliteStore(join(stateDir, "searches.sqlite")),
      db,
      counter: createDbCounter(db),
      vocab,
      embedder,
      // Built by `corepack pnpm embed`; the vectors are loaded on the first search by description.
      vectors: vectorLoader(join(stateDir, "embeddings.sqlite"), embedder.model, embedder.dimensions),
      // Built by `corepack pnpm knowledge` and `corepack pnpm embed:knowledge`; loaded on the first knowledge question.
      knowledge: knowledgeLoader(join(stateDir, "knowledge", "chunks.json"), join(stateDir, "embeddings.sqlite"), embedder.model, embedder.dimensions),
      // Gmail when EMAIL_USER and EMAIL_PASSWORD are set (to that address only); otherwise a local outbox folder.
      email: { drafts: createSqliteDraftStore(join(stateDir, "searches.sqlite")), mailer: createMailer(process.env, join(stateDir, "outbox")) },
    };
    // Needs channels.whatsapp.pluginHooks.messageReceived: true to receive
    // WhatsApp messages; without it, quotes are checked against the model's copy.
    const messages = createMessageLog();
    api.on("message_received", (event, ctx) => recordInbound(messages, event, ctx));
    // OpenClaw builds the tools for each run, so each run's tools keep their own attempt count:
    // a retry the model never sent can't carry into the user's next message.
    for (const name of TOOL_NAMES) {
      api.registerTool((ctx) => createTools(deps, ctx.sessionKey, messages)[name], { name });
    }
  },
});
