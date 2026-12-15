// Week 8: embeds the knowledge pieces built by `corepack pnpm knowledge` into
// the knowledge table of the local vector store. Re-running only embeds new or
// changed pieces and drops the vectors of pieces that are gone.
//
// Usage: corepack pnpm embed:knowledge [--dry-run] [--provider gemini|fake]
//        [--chunks <file>] [--out <file>]
//
// Only pieces marked `embed` are sent: Primer, Trestle, schema and market
// summaries (approved by the mentor, 2026-12-14). Handbook pieces never are;
// the run stops if one would be. It never prints piece text.
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import {
  createVectorStore,
  estimateTokens,
  fakeEmbedder,
  geminiEmbedder,
  planKnowledgeEmbedding,
  runEmbedding,
  type Embedder,
  type KnowledgeChunk,
} from "../packages/core/src/index.ts";

// Listed price per million input tokens, checked 2026-12-04 (Gemini pricing page).
const GEMINI_PRICE = 0.15;
const PROVIDERS: Record<string, () => Embedder> = {
  gemini: () => geminiEmbedder({ apiKey: process.env.GEMINI_API_KEY }),
  fake: () => fakeEmbedder(64),
};

const fail = (message: string): never => {
  console.error(`${message}\nUsage: corepack pnpm embed:knowledge [--dry-run] [--provider gemini|fake] [--chunks <file>] [--out <file>]`);
  process.exit(1);
};
const { values } = parseArgs({
  options: {
    "dry-run": { type: "boolean", default: false },
    provider: { type: "string" },
    chunks: { type: "string" },
    out: { type: "string" },
  },
});
const providerName = values.provider;
if (providerName && !PROVIDERS[providerName]) fail(`Unknown provider "${providerName}".`);
if (!providerName && !values["dry-run"]) fail("Give --provider, or use --dry-run.");

const stateDir = process.env.IDX_STATE_DIR ?? join(homedir(), ".openclaw", "idx-agent");
const chunksFile = values.chunks ?? join(stateDir, "knowledge", "chunks.json");
if (!existsSync(chunksFile)) fail(`No pieces at ${chunksFile}. Run corepack pnpm knowledge first.`);
const out = values.out ?? join(stateDir, providerName === "fake" ? "embeddings-fake.sqlite" : "embeddings.sqlite");

const chunks = JSON.parse(readFileSync(chunksFile, "utf8")) as KnowledgeChunk[];
let embedder: Embedder | undefined;
try {
  embedder = providerName ? PROVIDERS[providerName]() : undefined;
} catch (error) {
  fail((error as Error).message);
}
// A dry run must not create the store, so it only reads one that already exists.
const store =
  embedder && (!values["dry-run"] || existsSync(out))
    ? createVectorStore(out, embedder.model, embedder.dimensions, "knowledge_embeddings")
    : undefined;
const plan = planKnowledgeEmbedding(chunks, store?.hashes() ?? new Map());
const sources = new Map(chunks.map((c) => [c.id, c.source]));
if (plan.toEmbed.some((item) => sources.get(item.id) === "handbook")) fail("A handbook piece is marked to embed; refusing to send it.");
const tokens = plan.toEmbed.reduce((sum, item) => sum + estimateTokens(item.text), 0);

console.log(`pieces read: ${chunks.length}; never embedded (handbook): ${plan.notEmbedded}`);
console.log(`  already embedded: ${plan.unchanged}, to embed: ${plan.toEmbed.length}, to drop: ${plan.toRemove.length}`);
if (!store) console.log("  (without --provider the store is not read, so every piece counts as to embed)");
console.log(`  estimated tokens to send: ${tokens.toLocaleString("en-US")}, estimated cost with Gemini: $${((tokens / 1e6) * GEMINI_PRICE).toFixed(3)}`);
if (values["dry-run"]) console.log("dry run: nothing sent, nothing written");
else if (embedder && store) {
  console.log(`embedding with ${embedder.model} (${embedder.dimensions} numbers) into ${out}`);
  const result = await runEmbedding(plan, embedder, store);
  console.log(`embedded ${result.embedded}, dropped ${result.removed}; the knowledge table holds ${store.load().ids.length} vectors`);
}
store?.close();
