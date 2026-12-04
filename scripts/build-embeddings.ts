// Embeds every active listing's text into a local vector store. Re-running
// only embeds new or changed listings and removes ones that are gone.
//
// Usage: corepack pnpm embed [--dry-run] [--provider fake] [--limit N]
//        [--format full|remarks] [--out <file>] [--dimensions N (fake only)]
//
// --dry-run reads the database and reports what a run would send and cost; it
// sends nothing and writes nothing. It never prints listing text.
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import {
  createDb,
  createVectorStore,
  embeddingSource,
  estimateTokens,
  fakeEmbedder,
  planEmbedding,
  runEmbedding,
  type EmbedListingRow,
  type Embedder,
  type TextFormat,
} from "../packages/core/src/index.ts";

// Listed prices per million input tokens, checked 2026-12-04 (OpenAI model page; Gemini pricing page).
const PRICES = { "OpenAI text-embedding-3-small": 0.02, "Gemini gemini-embedding-001": 0.15 };

// Real providers are added in Milestone 3, once one is chosen and sending listing text is approved.
const PROVIDERS: Record<string, (dimensions?: number) => Embedder> = {
  fake: (dimensions) => fakeEmbedder(dimensions ?? 64),
};

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

function readFlags() {
  try {
    return parseArgs({
      options: {
        "dry-run": { type: "boolean", default: false },
        provider: { type: "string" },
        limit: { type: "string" },
        format: { type: "string", default: "full" },
        out: { type: "string" },
        dimensions: { type: "string" },
      },
    }).values;
  } catch (error) {
    fail(`${(error as Error).message}. See the usage at the top of scripts/build-embeddings.ts.`);
  }
}

const values = readFlags();

const format = values.format as TextFormat;
if (format !== "full" && format !== "remarks") fail(`--format must be "full" or "remarks", not "${values.format}".`);
const limit = values.limit === undefined ? undefined : Number(values.limit);
if (limit !== undefined && !(Number.isInteger(limit) && limit > 0)) fail("--limit must be a whole number above 0.");
const providerName = values.provider;
if (providerName && !PROVIDERS[providerName]) fail(`Unknown provider "${providerName}". Available now: ${Object.keys(PROVIDERS).join(", ")}.`);
if (!providerName && !values["dry-run"]) fail("Give --provider (available now: fake), or use --dry-run.");
if (values.dimensions && providerName !== "fake") fail("--dimensions is only for the fake provider.");

const embedder = providerName ? PROVIDERS[providerName](values.dimensions ? Number(values.dimensions) : undefined) : undefined;
const stateDir = process.env.IDX_STATE_DIR ?? join(homedir(), ".openclaw", "idx-agent");
const out = values.out ?? join(stateDir, providerName === "fake" ? "embeddings-fake.sqlite" : "embeddings.sqlite");

const db = createDb();
try {
  const started = performance.now();
  const rows = await db.query<EmbedListingRow>(embeddingSource());
  // A dry run must not create the store, so it only reads one that already exists.
  const store = embedder && (!values["dry-run"] || existsSync(out)) ? createVectorStore(out, embedder.model, embedder.dimensions) : undefined;
  const plan = planEmbedding(rows, store?.hashes() ?? new Map(), format, limit);
  const tokens = plan.toEmbed.reduce((sum, item) => sum + estimateTokens(item.text), 0);

  console.log(`listings read: ${rows.length}`);
  console.log(`  no listing ID: ${plan.missingId}, repeated ID: ${plan.duplicateIds}, no text to match: ${plan.emptyText}`);
  console.log(`  already embedded: ${plan.unchanged}, to embed: ${plan.toEmbed.length}, to remove: ${plan.toRemove.length}`);
  console.log(`  format: ${format}, estimated tokens to send: ${tokens.toLocaleString("en-US")}`);
  for (const [name, perMillion] of Object.entries(PRICES)) {
    console.log(`  estimated cost with ${name}: $${((tokens / 1e6) * perMillion).toFixed(2)}`);
  }

  if (values["dry-run"]) {
    console.log("dry run: nothing sent, nothing written");
  } else if (embedder && store) {
    console.log(`embedding with ${embedder.model} (${embedder.dimensions} numbers) into ${out}`);
    let lastShown = 0;
    const result = await runEmbedding(plan, embedder, store, (done, total) => {
      if (done === total || done - lastShown >= 2000) {
        console.log(`  ${done}/${total}`);
        lastShown = done;
      }
    });
    console.log(`embedded ${result.embedded}, removed ${result.removed}`);
    const loadStart = performance.now();
    const { ids } = store.load();
    console.log(`store holds ${ids.length} vectors; loading them took ${Math.round(performance.now() - loadStart)} ms`);
  }
  store?.close();
  console.log(`done in ${((performance.now() - started) / 1000).toFixed(1)} s`);
} finally {
  await db.close();
}
