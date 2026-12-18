// Week 7 quality review: runs 10 listings through "more like this one" (no chat
// model involved) and writes each listing, its 5 recommendations with their
// points, and its price check, for a person to judge. Code checks the rules
// (type, no copies); only a person can tell whether the homes feel alike.
//
// Usage: node scripts/recommend-review.ts   (needs MySQL and the vector store from `corepack pnpm embed`)
// Output: eval-logs/recommend/review.md (gitignored: it holds real listings).
import { mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  createDb,
  createDbCounter,
  createMemoryStore,
  createVectorStore,
  indexFromStore,
  loadVocabulary,
  recommend,
  stripContacts,
  type RecommendDeps,
  type TargetRow,
} from "../packages/core/src/index.ts";

// 10 city and type pairs: 5 cities, 3 types. One listing of each is picked at random (fixed seed).
const PAIRS: [city: string, type: string][] = [
  ["Los Angeles", "SingleFamilyResidence"],
  ["Los Angeles", "Condominium"],
  ["San Diego", "Condominium"],
  ["San Diego", "Townhouse"],
  ["Irvine", "SingleFamilyResidence"],
  ["Irvine", "Townhouse"],
  ["Pasadena", "SingleFamilyResidence"],
  ["Pasadena", "Condominium"],
  ["Long Beach", "Condominium"],
  ["Palm Springs", "SingleFamilyResidence"],
];
const SEED = 7;
const MODEL = "gemini-embedding-001";
const DIMENSIONS = 768;

const outDir = join(import.meta.dirname, "..", "eval-logs", "recommend");
const stateDir = process.env.IDX_STATE_DIR ?? join(homedir(), ".openclaw", "idx-agent");
const store = createVectorStore(join(stateDir, "embeddings.sqlite"), MODEL, DIMENSIONS);
const index = indexFromStore(store, MODEL, DIMENSIONS);
store.close();
const withVector = new Set(index.ids);
const db = createDb();
const deps: RecommendDeps = {
  store: createMemoryStore(),
  db,
  counter: createDbCounter(db),
  vocab: loadVocabulary(),
  vectors: () => index,
};

const dollars = (n: unknown) => (n === null || n === undefined ? "—" : `$${Math.round(Number(n)).toLocaleString("en-US")}`);
const quote = (text: string | null, chars: number) => {
  const clean = stripContacts(text ?? "").replace(/\s+/g, " ").trim();
  return clean.length > chars ? `${clean.slice(0, chars)}…` : clean || "(no description)";
};

const lines = [
  "# Week 7 quality review: homes like this one",
  "",
  "For each listing: would someone who liked it want to see these 5? Tick the ones that fit,",
  "and note any that clearly don't (wrong feel, wrong price range, a repeat). Then check the",
  "price check sentence reads right.",
  "",
];

for (const [i, [city, type]] of PAIRS.entries()) {
  const pool = await db.query<TargetRow>({
    sql: "SELECT L_ListingID, L_Type_, L_Address, L_City, L_SystemPrice, L_Keyword2, LM_Int2_3, L_DisplayId, L_Remarks FROM rets_property WHERE L_City = ? AND L_Type_ = ? AND L_SystemPrice > 0 AND LM_Int2_3 > 0 ORDER BY RAND(?) LIMIT 50",
    params: [city, type, SEED + i],
  });
  const target = pool.find((row) => withVector.has(row.L_ListingID));
  if (!target) {
    lines.push(`## ${i + 1}. ${city}, ${type}: no listing with a description vector`, "");
    continue;
  }
  const session = `review-${i}`;
  deps.store.saveShown(session, [{ n: 1, listingId: target.L_ListingID }]);
  const result = await recommend(deps, session, { listing: "1" });

  lines.push(
    `## ${i + 1}. ${target.L_Address}, ${target.L_City} (${type})`,
    "",
    `${dollars(target.L_SystemPrice)} · ${target.L_Keyword2 ?? "—"} bd · ${target.LM_Int2_3 ?? "—"} sq ft · MLS# ${target.L_DisplayId}`,
    "",
    `> ${quote(target.L_Remarks, 400)}`,
    "",
  );
  if (result.outcome !== "ok" || !result.matches) {
    lines.push(`Outcome: ${result.outcome}. ${result.instruction}`, "");
    continue;
  }
  if (result.factsOnly) lines.push("_Matched on the facts only (no description vector)._", "");
  for (const [n, match] of result.matches.entries()) {
    const p = match.points;
    lines.push(
      `- [ ] fits: **${n + 1}.** ${match.card.split("\n")[0].replace(/^\d+\. /, "")} · ${match.card.split("\n")[1].trim()}`,
      `  points ${p.total} (price ${p.price}, beds ${p.beds}, city ${p.city}, size ${p.sqft}, description ${p.description}) · ${match.because.join(", ")}`,
      `  > ${quote(match.remarks, 300)}`,
    );
  }
  lines.push("", result.priceCheckText ?? "", "", "Notes:", "", "---", "");
}

await db.close();
mkdirSync(outDir, { recursive: true });
const path = join(outDir, "review.md");
writeFileSync(path, lines.join("\n"));
console.log(`wrote ${path}`);
