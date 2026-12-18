// Week 8 Milestone 3: how often the knowledge search puts the right piece in
// its first results, for each search setting, on the labelled questions in
// fixtures/knowledge-questions.json.
//
// Usage: node scripts/knowledge-experiment.ts
//
// Needs the pieces (corepack pnpm knowledge) and their vectors (corepack pnpm
// embed:knowledge --provider gemini). Embeds the questions once with Gemini and
// keeps them in eval-logs/knowledge/ (gitignored). Prints ids, never piece text.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  buildKnowledgeBase,
  checkedEmbed,
  createVectorStore,
  geminiEmbedder,
  indexFromStore,
  scoreRetrieval,
  searchKnowledge,
  withRetry,
  type KnowledgeChunk,
  type SearchOptions,
} from "../packages/core/src/index.ts";

type Question = { id: string; set: "tune" | "check"; question: string; expected: string[] };

const SETTINGS: Record<string, SearchOptions> = {
  "keywords only": { vectors: false },
  "vectors only": { keywords: false },
  both: {},
  "both, no synonyms": { synonyms: false },
  "both, market needs city": { marketNeedsCity: true },
};

const stateDir = process.env.IDX_STATE_DIR ?? join(homedir(), ".openclaw", "idx-agent");
const chunks = JSON.parse(readFileSync(join(stateDir, "knowledge", "chunks.json"), "utf8")) as KnowledgeChunk[];
const { questions } = JSON.parse(readFileSync("fixtures/knowledge-questions.json", "utf8")) as { questions: Question[] };
const known = new Set(chunks.map((c) => c.id));
const unknown = questions.flatMap((q) => q.expected.filter((id) => !known.has(id)).map((id) => `${q.id}: ${id}`));
if (unknown.length) throw new Error(`Expected pieces that the build does not have: ${unknown.join(", ")}`);

const embedder = geminiEmbedder({ apiKey: process.env.GEMINI_API_KEY });
const store = createVectorStore(join(stateDir, "embeddings.sqlite"), embedder.model, embedder.dimensions, "knowledge_embeddings");
const kb = buildKnowledgeBase(chunks, indexFromStore(store, embedder.model, embedder.dimensions));
store.close();

// Question vectors, cached by question text so an edited question is embedded again.
const logDir = join("eval-logs", "knowledge");
mkdirSync(logDir, { recursive: true });
const cacheFile = join(logDir, `query-vectors-${embedder.model}-${embedder.dimensions}.json`);
const cache: Record<string, number[]> = existsSync(cacheFile) ? JSON.parse(readFileSync(cacheFile, "utf8")) : {};
const missing = questions.map((q) => q.question).filter((text) => !cache[text]);
if (missing.length) {
  const vectors = await withRetry(() => checkedEmbed(embedder, missing, "query"));
  missing.forEach((text, i) => (cache[text] = Array.from(vectors[i])));
  writeFileSync(cacheFile, JSON.stringify(cache));
}

const rows: string[] = [];
const details: Record<string, Record<string, string[]>> = {};
for (const [name, options] of Object.entries(SETTINGS)) {
  details[name] = {};
  const cells: string[] = [];
  for (const set of ["tune", "check"] as const) {
    const cases = questions
      .filter((q) => q.set === set)
      .map((q) => {
        const got = searchKnowledge(kb, q.question, Float32Array.from(cache[q.question]), 4, options).map((h) => h.id);
        details[name][q.id] = got;
        return { id: q.id, expected: q.expected, got };
      });
    const at1 = scoreRetrieval(cases, 1);
    const at4 = scoreRetrieval(cases, 4);
    cells.push(`${set} @1 ${at1.hits}/${at1.total}  @4 ${at4.hits}/${at4.total}${at4.misses.length ? ` (missed: ${at4.misses.join(", ")})` : ""}`);
  }
  rows.push(`${name.padEnd(26)} ${cells.join("   |   ")}`);
}
console.log(rows.join("\n"));
writeFileSync(join(logDir, "results.json"), JSON.stringify(details, null, 1));
console.log(`top-4 ids per question and setting: ${join(logDir, "results.json")}`);
