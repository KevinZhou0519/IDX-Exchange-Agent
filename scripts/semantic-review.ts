// Week 6 quality review: runs a few descriptions through the search by
// description (no chat model involved) and writes the results, with scores and
// remarks, for a person to judge. No script can tell whether "charming" fits.
//
// Usage: node scripts/semantic-review.ts   (needs GEMINI_API_KEY and the vector store from `corepack pnpm embed`)
// Output: eval-logs/semantic/review.md (gitignored: it holds real listings).
import { mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  createDb,
  createDbCounter,
  createMemoryStore,
  createVectorStore,
  geminiEmbedder,
  indexFromStore,
  loadVocabulary,
  semanticSearch,
  type Extraction,
  type SemanticDeps,
} from "../packages/core/src/index.ts";

type Review = { city?: string; maxPrice?: [number, string]; wishes: string };

// Different from the Week 6 test set, so the review isn't graded on what the settings were tuned on.
const REVIEWS: Review[] = [
  { city: "Irvine", wishes: "bright modern townhome with an open kitchen" },
  { city: "San Diego", wishes: "ocean view home with a deck for watching sunsets" },
  { city: "Los Angeles", maxPrice: [1_200_000, "under $1.2M"], wishes: "spanish revival with original tile" },
  { city: "Palm Springs", wishes: "desert landscaping and a casita for guests" },
  { city: "Santa Barbara", wishes: "cottage with a garden near the beach" },
  { wishes: "horse property with room for a barn" },
  { city: "Sacramento", wishes: "farmhouse style kitchen with a big pantry" },
  { city: "Long Beach", wishes: "loft with exposed brick and high ceilings" },
  { city: "Riverside", wishes: "large lot with RV parking and a workshop" },
  { city: "Irvine", wishes: "home office with lots of natural light on a quiet street" },
  { wishes: "castle with a moat and a drawbridge" },
];

const outDir = join(import.meta.dirname, "..", "eval-logs", "semantic");
const stateDir = process.env.IDX_STATE_DIR ?? join(homedir(), ".openclaw", "idx-agent");
const embedder = geminiEmbedder({ apiKey: process.env.GEMINI_API_KEY });
const store = createVectorStore(join(stateDir, "embeddings.sqlite"), embedder.model, embedder.dimensions);
const index = indexFromStore(store, embedder.model, embedder.dimensions);
store.close();
const db = createDb();
const deps: SemanticDeps = {
  store: createMemoryStore(),
  db,
  counter: createDbCounter(db),
  vocab: loadVocabulary(),
  embedder,
  vectors: () => index,
};

const lines = [
  "# Week 6 quality review: search by description",
  "",
  "For each description: do the 5 homes fit? Note any that clearly don't, and any repeats.",
  "",
];
try {
  for (const [i, review] of REVIEWS.entries()) {
    const where = [review.city && `in ${review.city}`, review.maxPrice?.[1]].filter(Boolean).join(" ");
    const input: Extraction = {
      text: `${review.wishes} ${where}`.trim(),
      attempt: 1,
      wishes: review.wishes,
      ...(review.city ? { cities: [{ value: review.city, evidence: review.city }] } : {}),
      ...(review.maxPrice ? { maxPrice: { value: review.maxPrice[0], evidence: review.maxPrice[1] } } : {}),
    };
    const started = performance.now();
    const result = await semanticSearch(deps, `review-${i}`, input);
    const ms = Math.round(performance.now() - started);
    lines.push(`## ${i + 1}. ${review.wishes}${where ? ` (${where})` : " (all of California)"}`, "");
    lines.push(`Outcome: ${result.outcome}, ${ms} ms`, "");
    for (const [n, m] of (result.matches ?? []).entries()) {
      lines.push(`- [ ] fits · ${n + 1}. ${m.card.split("\n")[0].replace(/^\d+\.\s*/, "")} (score ${m.score.toFixed(3)})`, `  > ${m.remarks}`);
    }
    lines.push("");
    console.log(`${i + 1}. ${result.outcome} · ${result.matches?.length ?? 0} matches · ${ms} ms · ${review.wishes}`);
  }
} finally {
  await db.close();
}
mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, "review.md"), lines.join("\n"));
console.log(`wrote ${join(outDir, "review.md")}`);
