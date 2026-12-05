// Week 6 Milestone 3: on a sample of cities, compares keyword, vector and
// merged rankings and the two text formats, against listings a person marked
// as fitting each description (fixtures/semantic-queries.json).
//
// Usage: node scripts/semantic-experiment.ts pool    embed the sample both ways (sends listing text to
//                                                    Gemini) and write labels.md to fill in
//        node scripts/semantic-experiment.ts score   read the filled-in labels.md and print the comparison
//
// Real listing text, IDs and scores are written only to eval-logs/semantic/ (gitignored).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  checkedEmbed,
  createDb,
  createVectorStore,
  embeddingSource,
  fuseRankings,
  geminiEmbedder,
  indexFromStore,
  keywordRanking,
  parseLabels,
  planEmbedding,
  precisionAt,
  rankByVector,
  runEmbedding,
  sensitiveRequest,
  splitNegations,
  stripContacts,
  topDistinct,
  withRetry,
  type EmbedListingRow,
  type ResolvedFilters,
  type TextFormat,
} from "../packages/core/src/index.ts";

type Query = { id: string; wishes: string; cities?: string[]; offTopic?: boolean };
type Fixture = { sampleCities: string[]; queries: Query[] };
type Scored = { id: string; score: number };
type Rankings = {
  model: string;
  dimensions: number;
  queries: Record<string, { keyword: string[]; full: Scored[]; remarks: Scored[] }>;
  /** Cleaned remarks per listing, for removing repeated descriptions when scoring. */
  remarks: Record<string, string>;
};

const DIR = join(import.meta.dirname, "..", "eval-logs", "semantic");
const FORMATS: TextFormat[] = ["full", "remarks"];
const POOL = 50;
const K = 5;
const DIMENSIONS = 768;

const root = join(import.meta.dirname, "..");
const fixture = JSON.parse(readFileSync(join(root, "fixtures", "semantic-queries.json"), "utf8")) as Fixture;
const rankingsPath = join(DIR, "rankings.json");
const labelsPath = join(DIR, "labels.md");

/** Each method's top 5 as the search would show them (repeated descriptions dropped). */
function methodTops(r: Rankings["queries"][string], textOf: (id: string) => string): Record<string, string[]> {
  const ids = (list: Scored[]) => list.map((s) => s.id);
  const lists: Record<string, string[]> = {
    keyword: r.keyword,
    "vector full": ids(r.full),
    "vector remarks": ids(r.remarks),
    "merged full": fuseRankings([ids(r.full), r.keyword]),
    "merged remarks": fuseRankings([ids(r.remarks), r.keyword]),
  };
  return Object.fromEntries(Object.entries(lists).map(([name, list]) => [name, topDistinct(list, textOf, K)]));
}

function cityFilter(cities: string[]): ResolvedFilters {
  return { cities: [{ values: cities, input: cities.join(", "), match: "exact", activeListings: 0 }], sources: {} };
}

async function pool() {
  for (const q of fixture.queries) {
    if (sensitiveRequest(q.wishes)) throw new Error(`${q.id} would be declined; pick another description.`);
    if (splitNegations(q.wishes).negative.length) throw new Error(`${q.id} has a part that would be set aside.`);
  }
  // The search embeds and keyword-matches the positive part, so the experiment does too.
  const matchText = (q: Query) => splitNegations(q.wishes).positive;
  mkdirSync(DIR, { recursive: true });
  const embedder = geminiEmbedder({ apiKey: process.env.GEMINI_API_KEY, dimensions: DIMENSIONS });
  const db = createDb();
  try {
    const sample = new Set(fixture.sampleCities);
    const rows = new Map<string, EmbedListingRow>();
    for (const row of await db.query<EmbedListingRow>(embeddingSource())) {
      if (row.L_ListingID && sample.has(row.L_City ?? "") && !rows.has(row.L_ListingID)) rows.set(row.L_ListingID, row);
    }
    console.log(`sample listings: ${rows.size}`);

    const indexes = Object.fromEntries(
      await Promise.all(
        FORMATS.map(async (format) => {
          const store = createVectorStore(join(DIR, `sample-${format}.sqlite`), embedder.model, embedder.dimensions);
          const plan = planEmbedding([...rows.values()], store.hashes(), format);
          const done = await runEmbedding(plan, embedder, store);
          console.log(`${format}: embedded ${done.embedded}, already stored ${plan.unchanged}, no text ${plan.emptyText}`);
          const index = indexFromStore(store, embedder.model, embedder.dimensions);
          store.close();
          return [format, index] as const;
        }),
      ),
    );

    const queryVectors = await withRetry(() => checkedEmbed(embedder, fixture.queries.map(matchText), "query"));
    const rankings: Rankings = { model: embedder.model, dimensions: embedder.dimensions, queries: {}, remarks: {} };
    for (const [i, q] of fixture.queries.entries()) {
      const cities = new Set(q.cities ?? fixture.sampleCities);
      const candidates = new Set([...rows.values()].filter((r) => cities.has(r.L_City ?? "")).map((r) => r.L_ListingID!));
      const hits = await db.query<{ listing_id: string }>(keywordRanking(cityFilter([...cities]), matchText(q), POOL));
      rankings.queries[q.id] = {
        keyword: hits.map((h) => h.listing_id),
        full: rankByVector(indexes.full, queryVectors[i], candidates, POOL),
        remarks: rankByVector(indexes.remarks, queryVectors[i], candidates, POOL),
      };
    }
    for (const [id, row] of rows) rankings.remarks[id] = stripContacts(row.L_Remarks ?? "");
    writeFileSync(rankingsPath, JSON.stringify(rankings));

    const textOf = (id: string) => rankings.remarks[id] ?? id;
    const lines = [
      "# Week 6 test set: which listings fit each description?",
      "",
      "For each description, change `[ ]` to `[x]` for every listing that fits it.",
      "Judge only from the text shown; the order is by ID, not by any ranking.",
      "Descriptions marked OFF-TOPIC should fit nothing; mark one only if it really fits.",
      "",
    ];
    let judgements = 0;
    for (const q of fixture.queries) {
      const ids = [...new Set(Object.values(methodTops(rankings.queries[q.id], textOf)).flat())].sort();
      judgements += ids.length;
      const where = (q.cities ?? fixture.sampleCities).join(", ");
      lines.push(`## ${q.id} · ${q.offTopic ? "OFF-TOPIC · " : ""}${where} · ${q.wishes}`, "");
      for (const id of ids) {
        const r = rows.get(id);
        const facts = r ? [r.L_Type_, r.L_City, `${r.L_Keyword2 ?? "?"} bd`, `${r.LM_Int2_3 ?? "?"} sqft`].filter(Boolean).join(", ") : "";
        lines.push(`- [ ] ${id} | ${facts} | ${textOf(id).slice(0, 600)}`);
      }
      lines.push("");
    }
    const target = existsSync(labelsPath) && /- \[[xX]\]/.test(readFileSync(labelsPath, "utf8")) ? join(DIR, "labels.new.md") : labelsPath;
    writeFileSync(target, lines.join("\n"));
    console.log(`wrote ${target}: ${fixture.queries.length} descriptions, ${judgements} listings to judge`);
  } finally {
    await db.close();
  }
}

const pct = (x: number) => `${Math.round(x * 100)}%`;
const quantile = (sorted: number[], q: number) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] : NaN);

function score() {
  const rankings = JSON.parse(readFileSync(rankingsPath, "utf8")) as Rankings;
  const labels = parseLabels(readFileSync(labelsPath, "utf8"));
  const textOf = (id: string) => rankings.remarks[id] ?? id;
  const totals = new Map<string, number[]>();
  const perQuery: string[] = [];
  let unjudged = 0;
  const onTopic = fixture.queries.filter((q) => !q.offTopic);

  for (const q of onTopic) {
    const label = labels.get(q.id);
    if (!label) throw new Error(`${q.id} has no labels.`);
    const tops = methodTops(rankings.queries[q.id], textOf);
    const row = [`${q.id} (${label.relevant.size} fit)`];
    for (const [method, top] of Object.entries(tops)) {
      unjudged += top.filter((id) => !label.judged.has(id)).length;
      const p = precisionAt(top, label.relevant, K);
      totals.set(method, [...(totals.get(method) ?? []), p]);
      row.push(`${method} ${pct(p)}`);
    }
    perQuery.push(row.join(" · "));
  }

  console.log(`precision@${K}, mean over ${onTopic.length} descriptions (higher is better):`);
  for (const [method, ps] of totals) console.log(`  ${method.padEnd(15)} ${pct(ps.reduce((a, b) => a + b, 0) / ps.length)}`);
  console.log("\nper description:");
  for (const line of perQuery) console.log(`  ${line}`);
  if (unjudged) console.log(`\nwarning: ${unjudged} top-5 listings were never judged; scores above count them as misses`);

  for (const format of FORMATS) {
    const fit: number[] = [];
    const notFit: number[] = [];
    for (const q of onTopic) {
      const label = labels.get(q.id)!;
      for (const s of rankings.queries[q.id][format]) {
        if (label.relevant.has(s.id)) fit.push(s.score);
        else if (label.judged.has(s.id)) notFit.push(s.score);
      }
    }
    const offTopicTop = fixture.queries.filter((q) => q.offTopic).map((q) => rankings.queries[q.id][format][0]?.score ?? NaN);
    fit.sort((a, b) => a - b);
    notFit.sort((a, b) => a - b);
    const f = (x: number) => x.toFixed(3);
    console.log(`\nscores, vector ${format}:`);
    console.log(`  fits:        lowest ${f(fit[0])}, 5th pct ${f(quantile(fit, 0.05))}, 10th pct ${f(quantile(fit, 0.1))}, median ${f(quantile(fit, 0.5))} (${fit.length})`);
    console.log(`  doesn't fit: median ${f(quantile(notFit, 0.5))}, 90th pct ${f(quantile(notFit, 0.9))}, highest ${f(notFit.at(-1)!)} (${notFit.length})`);
    console.log(`  off-topic best match: ${offTopicTop.map(f).join(", ")}`);
    for (const floor of [0, 0.05, 0.1, 0.2].map((q) => quantile(fit, q))) {
      const keptFit = fit.filter((s) => s >= floor).length / fit.length;
      const droppedNot = notFit.filter((s) => s < floor).length / notFit.length;
      const offDropped = offTopicTop.filter((s) => s < floor).length;
      console.log(`  floor ${f(floor)}: keeps ${pct(keptFit)} of fits, drops ${pct(droppedNot)} of non-fits, drops ${offDropped}/${offTopicTop.length} off-topic best matches`);
    }
  }
}

const command = process.argv[2];
if (command === "pool") await pool();
else if (command === "score") score();
else {
  console.error("Usage: node scripts/semantic-experiment.ts pool|score");
  process.exit(1);
}
