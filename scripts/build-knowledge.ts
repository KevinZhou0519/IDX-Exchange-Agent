// Week 8: turns the knowledge sources into pieces for the knowledge search.
// The documents stay where they are (never in the repo); the pieces are written
// to the agent's state folder, outside the repo.
//
// Usage: corepack pnpm knowledge --primer <pdf> --trestle <pdf> --handbook <pdf>
//        [--handbook-pages 4-6] [--market-cities 10] [--out <file>]
//
// Reads the column lists, and a dated market summary for each of the cities
// with the most sales, from MySQL as the read-only user. Prints how many
// pieces each source gave, which pieces hold the handbook's three test answers,
// and how many columns of each table have a definition. Never prints document text.
import { mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import {
  activeByType,
  buildReport,
  citySales,
  cleanPdfText,
  createDb,
  handbookChunks,
  marketChunk,
  primerChunks,
  schemaChunk,
  tableColumns,
  topSoldCities,
  trestleChunks,
  windowOf,
  type KnowledgeChunk,
  type MarketSaleRow,
} from "../packages/core/src/index.ts";
import { pdfText } from "./lib/pdf-text.ts";

const TABLES = ["rets_property", "california_sold"] as const;

// Lines repeated on every page of each document.
const FURNITURE = {
  trestle: [/^Property \d{1,2}\/\d{1,2}\/\d{2}, \d{1,2}:\d{2} [AP]M$/, /^https:\/\/\S+ Page \d+ of \d+$/],
  handbook: [/^IDX Exchange \| AI Agentic Engineer Intern Handbook/, /^Confidential — .* Page \d+ of \d+$/],
  primer: [],
};

const { values } = parseArgs({
  options: {
    primer: { type: "string" },
    trestle: { type: "string" },
    handbook: { type: "string" },
    "handbook-pages": { type: "string", default: "4-6" },
    "market-cities": { type: "string", default: "10" },
    out: { type: "string" },
  },
});
const fail = (message: string): never => {
  console.error(`${message}\nUsage: corepack pnpm knowledge --primer <pdf> --trestle <pdf> --handbook <pdf> [--handbook-pages 4-6] [--market-cities 10] [--out <file>]`);
  process.exit(1);
};
if (!values.primer || !values.trestle || !values.handbook) fail("Give the three documents: --primer, --trestle and --handbook.");
const pages = /^(\d+)-(\d+)$/.exec(values["handbook-pages"]!) ?? fail("--handbook-pages must look like 4-6.");
const marketCities = Number(values["market-cities"]);
if (!Number.isInteger(marketCities) || marketCities < 0) fail("--market-cities must be a whole number, 0 or more.");
const stateDir = process.env.IDX_STATE_DIR ?? join(homedir(), ".openclaw", "idx-agent");
const out = values.out ?? join(stateDir, "knowledge", "chunks.json");

const chunks: KnowledgeChunk[] = [];
const db = createDb();
const columns: Record<string, { name: string; type: string }[]> = {};
try {
  // The column names first: they tell the handbook parser where a wrapped name starts.
  for (const table of TABLES) columns[table] = await db.query<{ name: string; type: string }>(tableColumns(table));
  const names = Object.fromEntries(TABLES.map((t) => [t, columns[t].map((c) => c.name)]));
  chunks.push(
    ...primerChunks(cleanPdfText(await pdfText(values.primer!), FURNITURE.primer)),
    ...trestleChunks(cleanPdfText(await pdfText(values.trestle!), FURNITURE.trestle)),
    ...handbookChunks(cleanPdfText(await pdfText(values.handbook!, [Number(pages[1]), Number(pages[2])]), FURNITURE.handbook), names),
    ...TABLES.map((t) => schemaChunk(t, columns[t])),
  );
  const madeOn = new Date().toISOString().slice(0, 10);
  const window = await windowOf(db);
  for (const { city } of marketCities ? await db.query<{ city: string }>(topSoldCities(marketCities)) : []) {
    const [rows, active] = await Promise.all([
      db.query<MarketSaleRow>(citySales([city])),
      db.query<{ type: string | null; total: number }>(activeByType([city])),
    ]);
    chunks.push(marketChunk(buildReport(city, rows, active, window), madeOn));
  }
} finally {
  await db.close();
}

const ids = new Set<string>();
for (const c of chunks) {
  if (ids.has(c.id)) fail(`Two pieces share the id ${c.id}.`);
  ids.add(c.id);
}
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, JSON.stringify(chunks, null, 1));

const count = (source: string) => chunks.filter((c) => c.source === source).length;
console.log(`pieces: ${chunks.length} (primer ${count("primer")}, trestle ${count("trestle")}, handbook ${count("handbook")}, schema ${count("schema")}, market ${count("market")})`);
console.log(`to embed: ${chunks.filter((c) => c.embed).length}; never embedded (handbook): ${chunks.filter((c) => !c.embed).length}`);
const holding = (pattern: RegExp) => chunks.filter((c) => pattern.test(c.text)).map((c) => c.id).slice(0, 6).join(", ") || "none";
console.log(`"What does DOM mean?"            → ${holding(/Days on Market \(DOM\)/)}`);
console.log(`"What columns are in california_sold?" → ${chunks.find((c) => c.id === "schema:california_sold") ? "schema:california_sold" : "none"}`);
console.log(`"What is a list-to-close ratio?" → ${holding(/sale-to-list ratio/i)}`);
const trestleNames = new Set(chunks.filter((c) => c.source === "trestle").flatMap((c) => c.names));
const handbookNames = new Set(chunks.filter((c) => c.source === "handbook").flatMap((c) => c.names));
for (const table of TABLES) {
  const cols = columns[table];
  const defined = cols.filter((c) => handbookNames.has(`${table}.${c.name}`.toLowerCase()) || trestleNames.has(c.name.toLowerCase()));
  const missing = cols.filter((c) => !defined.includes(c)).map((c) => c.name);
  console.log(`${table}: ${defined.length} of ${cols.length} columns have a definition${missing.length ? `; none for: ${missing.join(", ")}` : ""}`);
}
console.log(`wrote ${out}`);
