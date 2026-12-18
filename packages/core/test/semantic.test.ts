import { describe, expect, it } from "vitest";
import {
  KEEP_CARDS,
  checkedEmbed,
  createMemoryStore,
  DEFAULT_MIN_SCORE,
  fakeEmbedder,
  saveUpdate,
  semanticSearch,
  type Counter,
  type Db,
  type Embedder,
  type ListingRow,
  type SemanticDeps,
  type Sql,
  type VectorIndex,
} from "../src/index.ts";
import { fixtureVocab } from "./fixtures/vocab.ts";

// Made-up listings; never real data.
type Row = ListingRow & { L_ListingID: string };
const row = (id: string, city: string, remarks: string): Row => ({
  L_ListingID: id,
  L_Address: `${id} Example Ave`,
  L_City: city,
  L_Zip: "90000",
  L_SystemPrice: 900_000,
  L_Keyword2: 3,
  LM_Dec_3: "2.0",
  LM_Int2_3: 1500,
  AssociationFee: null,
  PoolPrivateYN: null,
  ViewYN: null,
  PhotoCount: 10,
  DaysOnMarket: 5,
  YearBuilt: 1925,
  L_DisplayId: `MLS-${id}`,
  PreviousListPrice: null,
  L_Remarks: remarks,
});

const LISTINGS: Row[] = [
  row("L1", "Pasadena", "Charming craftsman bungalow with original woodwork and mountain views."),
  row("L2", "Pasadena", "Modern glass condo with city lights and a rooftop deck."),
  row("L3", "Pasadena", "Charming craftsman bungalow with original woodwork and mountain views."), // same text as L1
  row("L4", "Irvine", "Craftsman home with mountain views and original woodwork, charming porch."),
  row("L5", "Pasadena", "Spanish revival with arched windows and a shaded courtyard."),
  row("L6", "Pasadena", "Craftsman with a wide porch, built-ins and views of the mountains. Call (626) 555-0100."),
  row("L7", "Pasadena", "Charming craftsman bungalow with original woodwork and mountain views. Two-car garage."), // near-copy of L1
];

async function vectorIndex(embedder: Embedder): Promise<VectorIndex> {
  const vectors = await checkedEmbed(embedder, LISTINGS.map((r) => r.L_Remarks!), "document");
  const matrix = new Float32Array(LISTINGS.length * embedder.dimensions);
  vectors.forEach((v, i) => matrix.set(v, i * embedder.dimensions));
  return { ids: LISTINGS.map((r) => r.L_ListingID), matrix, dimensions: embedder.dimensions, model: embedder.model };
}

/** A pretend database for the three semantic queries; it records every query. */
function fakeDb(keywordHits: string[] = []) {
  const queries: Sql[] = [];
  const db: Db = {
    async query<T>(q: Sql) {
      queries.push(q);
      if (q.sql.includes("MATCH(")) return keywordHits.map((id, i) => ({ listing_id: id, score: 10 - i })) as T[];
      if (q.sql.includes("WHERE L_ListingID IN")) return LISTINGS.filter((r) => q.params.includes(r.L_ListingID)) as T[];
      if (q.sql.startsWith("SELECT L_ListingID AS listing_id")) {
        return LISTINGS.filter((r) => q.params.includes(r.L_City!)).map((r) => ({ listing_id: r.L_ListingID })) as T[];
      }
      throw new Error(`unexpected query: ${q.sql}`);
    },
    close: async () => {},
  };
  return { db, queries };
}

const counter: Counter = {
  count: async () => 0,
  facet: async () => [],
  priceQuartiles: async () => [1, 2, 3],
};

// The fake embedder's scores mean nothing, so most tests switch off the tuned floor and keywords.
async function setup(options: SemanticDeps["options"] = { minScore: 0, useKeywords: false }, keywordHits: string[] = []) {
  const fake = fakeEmbedder(256);
  const embedded: string[][] = [];
  const embedder: Embedder = { ...fake, embed: async (texts, kind) => (embedded.push(texts), fake.embed(texts, kind)) };
  const index = await vectorIndex(fake);
  const { db, queries } = fakeDb(keywordHits);
  const deps: SemanticDeps = { store: createMemoryStore(), db, counter, vocab: fixtureVocab, embedder, vectors: () => index, options };
  return { deps, queries, embedded };
}

const pasadena = { value: "Pasadena", evidence: "Pasadena" };
const ask = (wishes?: string, cities = [pasadena]) => ({
  text: `${wishes ?? "homes"} in ${cities.map((c) => c.evidence).join(" or ")}`,
  attempt: 1,
  cities,
  ...(wishes === undefined ? {} : { wishes }),
});

describe("semanticSearch", () => {
  it("says so first when no description mentions the wish", async () => {
    const { deps } = await setup();
    const result = await semanticSearch(deps, "chat", ask("koi pond with a bamboo garden"));
    expect(result.outcome).toBe("ok");
    expect(result.text).toMatch(/^No listing's description clearly mentions "koi pond with a bamboo garden"; these are the closest:\n\n\*\*1\./);
    expect(result.text).not.toMatch(/Why it matched/);
  });

  it("returns the closest listings within the filters, without repeated descriptions", async () => {
    const { deps } = await setup();
    const result = await semanticSearch(deps, "chat", ask("charming craftsman bungalow with original woodwork and mountain views"));
    expect(result.outcome).toBe("ok");
    const ids = result.matches!.map((m) => m.listingId);
    expect(ids[0]).toBe("L1");
    expect(ids).not.toContain("L3"); // same description as L1
    expect(ids).not.toContain("L7"); // near-copy of L1
    expect(ids).not.toContain("L4"); // Irvine, outside the filter
    expect(ids.length).toBeLessThanOrEqual(5);
    expect(result.text).toMatch(/^\*\*1\. L1 Example Ave/);
    expect(result.instruction).toContain(KEEP_CARDS);
    // Why it matched: built in code, right under the address, copied from that listing's remarks.
    const lines = result.text!.split("\n");
    expect(lines[1]).toMatch(/^\s+Why it matched: "[^"`]*craftsman[^"`]*"$/i);
    expect(result.instruction).toMatch(/Why it matched/);
    expect(deps.store.get("chat")?.filters.wishes).toContain("craftsman");
    // The filters searched within, so an eval can check every match against them.
    expect(result.saved?.cities?.[0].values).toEqual(["Pasadena"]);
  });

  it("saves the matches as the chat's last cards shown, in match order", async () => {
    const { deps } = await setup();
    const result = await semanticSearch(deps, "chat", ask("charming craftsman bungalow with original woodwork and mountain views"));
    expect(deps.store.getShown("chat")).toEqual(result.matches!.map((m, i) => ({ n: i + 1, listingId: m.listingId })));
  });

  it("keeps the last cards shown when there is no strong match", async () => {
    const { deps } = await setup({ minScore: 0.999, useKeywords: false });
    deps.store.saveShown("chat", [{ n: 1, listingId: "EARLIER" }]);
    const result = await semanticSearch(deps, "chat", ask("castle with a moat"));
    expect(result.outcome).toBe("no_strong_match");
    expect(deps.store.getShown("chat")).toEqual([{ n: 1, listingId: "EARLIER" }]);
  });

  it("gives the model the cleaned remarks, without contact details", async () => {
    const { deps } = await setup();
    const result = await semanticSearch(deps, "chat", ask("craftsman with a wide porch and built-ins"));
    const l6 = result.matches!.find((m) => m.listingId === "L6")!;
    expect(l6.remarks).not.toMatch(/555/);
    expect(l6.remarks.length).toBeLessThanOrEqual(600);
  });

  it("searches every listing when no filter is set", async () => {
    const { deps } = await setup();
    const result = await semanticSearch(deps, "chat", { text: "x", attempt: 1, wishes: "craftsman home with mountain views and original woodwork, charming porch" });
    expect(result.matches!.map((m) => m.listingId)).toContain("L4");
  });

  it("matches only the positive part and reports what it set aside", async () => {
    const { deps, embedded } = await setup();
    const result = await semanticSearch(deps, "chat", ask("craftsman with mountain views, no HOA and not near the freeway"));
    expect(result.outcome).toBe("ok");
    expect(result.matchedOn).toBe("craftsman with mountain views");
    expect(result.ignored).toEqual(["no HOA", "not near the freeway"]);
    expect(embedded).toEqual([["craftsman with mountain views"]]);
    expect(result.instruction).toMatch(/can't match on what to avoid/i);
  });

  it("asks for a description when there is nothing positive to match", async () => {
    const { deps, embedded } = await setup();
    expect((await semanticSearch(deps, "chat", ask())).outcome).toBe("needs_wishes");
    expect((await semanticSearch(deps, "chat", ask("nothing fancy"))).outcome).toBe("needs_wishes");
    expect(embedded).toEqual([]);
  });

  it("tells the model to retry with `wishes` when the message already describes the home", async () => {
    const { deps } = await setup();
    const result = await semanticSearch(deps, "chat", ask());
    expect(result.instruction).toMatch(/already describes.*call mls_semantic_search again.*`wishes`/i);
    expect(result.instruction).toMatch(/same `attempt`/);
  });

  it("declines a sensitive wish before saving, querying or embedding anything", async () => {
    const { deps, queries, embedded } = await setup();
    const result = await semanticSearch(deps, "chat", ask("family-friendly area with a big yard"));
    expect(result).toMatchObject({ outcome: "declined", topic: "who_lives" });
    expect(queries).toEqual([]);
    expect(embedded).toEqual([]);
    expect(deps.store.get("chat")).toBeUndefined();
  });

  it("searches on the rest of a mixed message, but has the model decline the sensitive part first", async () => {
    const { deps, embedded } = await setup();
    const result = await semanticSearch(deps, "chat", {
      ...ask("craftsman bungalow"),
      text: "a craftsman bungalow in a safe neighborhood in Pasadena",
    });
    expect(result.outcome).toBe("ok");
    expect(result.declinedPart).toBe("safety");
    expect(result.instruction).toMatch(/^First decline that part in one sentence: "I can't help with how safe an area is/);
    expect(embedded).toEqual([["craftsman bungalow"]]);
  });

  it("checks the user's real message for a sensitive part when the plugin captured it", async () => {
    const { deps } = await setup();
    const result = await semanticSearch(deps, "chat", ask("craftsman bungalow"), "craftsman bungalow in Pasadena near lots of Christian families");
    expect(result.declinedPart).toBe("religion");
    expect(result.instruction).toMatch(/I can't help with searches based on religion/);
  });

  it("also declines a sensitive wish saved earlier by the filter search", async () => {
    const { deps, embedded } = await setup();
    saveUpdate(deps, "chat", ask("safe neighborhood"));
    const result = await semanticSearch(deps, "chat", ask(undefined));
    expect(result).toMatchObject({ outcome: "declined", topic: "safety" });
    expect(embedded).toEqual([]);
  });

  it("passes an update problem through, like update_search", async () => {
    const { deps, embedded } = await setup();
    const result = await semanticSearch(deps, "chat", ask("craftsman", [{ value: "Atlantis", evidence: "Atlantis" }]));
    expect(result.outcome).toBe("needs_retry");
    expect(result.update?.issues.length).toBeGreaterThan(0);
    expect(result.instruction).toMatch(/^Call mls_semantic_search again with attempt 2/);
    expect(result.instruction).not.toMatch(/need the user/);
    expect(embedded).toEqual([]);
  });

  it("says when no listing passes the filters, before embedding", async () => {
    const { deps, embedded } = await setup();
    const result = await semanticSearch(deps, "chat", ask("craftsman", [{ value: "Tustin", evidence: "Tustin" }]));
    expect(result.outcome).toBe("no_candidates");
    expect(embedded).toEqual([]);
  });

  it("shows nothing below the score floor", async () => {
    const { deps } = await setup({ minScore: 0.999 });
    expect((await semanticSearch(deps, "chat", ask("craftsman"))).outcome).toBe("no_strong_match");
  });

  it("merges keyword hits when keywords are switched on", async () => {
    const vectorOnly = await setup({ minScore: 0.3, useKeywords: false });
    const withKeywords = await setup({ minScore: 0.3, useKeywords: true }, ["L5"]);
    const wish = ask("charming craftsman bungalow with original woodwork and mountain views");
    expect((await semanticSearch(vectorOnly.deps, "chat", wish)).matches!.map((m) => m.listingId)).not.toContain("L5");
    const merged = await semanticSearch(withKeywords.deps, "chat", wish);
    expect(merged.matches!.map((m) => m.listingId)).toContain("L5");
    // A keyword hit that joins is still among the closest in meaning, so it has a score.
    expect(merged.matches!.find((m) => m.listingId === "L5")!.score).toBeLessThan(0.3);
  });

  it("never lets keywords alone add a listing", async () => {
    // "ZZ" matched the keywords but has no vector, so it is not near the description in meaning.
    const { deps } = await setup({ minScore: 0, useKeywords: true }, ["ZZ", "L5"]);
    const result = await semanticSearch(deps, "chat", ask("charming craftsman bungalow"));
    expect(result.matches!.map((m) => m.listingId)).not.toContain("ZZ");
    // When nothing passes the floor, keyword hits don't fill the list.
    const strict = await setup({ minScore: 0.999, useKeywords: true }, ["L5"]);
    expect((await semanticSearch(strict.deps, "chat", ask("charming craftsman bungalow"))).outcome).toBe("no_strong_match");
  });

  it("by default merges keyword hits and hides vector matches below the tuned floor", async () => {
    expect(DEFAULT_MIN_SCORE).toBe(0.6);
    const { deps, queries } = await setup({}, ["L5"]);
    const result = await semanticSearch(deps, "chat", ask("charming craftsman bungalow with original woodwork and mountain views"));
    expect(queries.some((q) => q.sql.includes("MATCH("))).toBe(true);
    expect(result.matches!.map((m) => m.listingId)).toContain("L5");
    // Above the floor, unless the keywords brought it in.
    for (const m of result.matches!) expect(m.score >= DEFAULT_MIN_SCORE || m.listingId === "L5").toBe(true);
  });

  it("is unavailable when vectors are missing, from another model, or the embedder fails or hangs", async () => {
    const missing = await setup();
    missing.deps.vectors = () => null;
    expect((await semanticSearch(missing.deps, "chat", ask("craftsman"))).outcome).toBe("unavailable");

    const otherModel = await setup();
    const index = otherModel.deps.vectors()!;
    otherModel.deps.vectors = () => ({ ...index, model: "another-model" });
    expect((await semanticSearch(otherModel.deps, "chat", ask("craftsman"))).outcome).toBe("unavailable");

    const failing = await setup();
    failing.deps.embedder = { ...failing.deps.embedder, embed: async () => { throw new Error("network down"); } };
    expect((await semanticSearch(failing.deps, "chat", ask("craftsman"))).outcome).toBe("unavailable");

    const hanging = await setup({ minScore: 0, useKeywords: false, timeoutMs: 20 });
    hanging.deps.embedder = { ...hanging.deps.embedder, embed: () => new Promise(() => {}) };
    expect((await semanticSearch(hanging.deps, "chat", ask("craftsman"))).outcome).toBe("unavailable");
  });
});
