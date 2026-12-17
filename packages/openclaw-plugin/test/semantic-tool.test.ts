import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  checkedEmbed,
  createMessageLog,
  createVectorStore,
  fakeEmbedder,
  textHash,
  type Db,
  type ListingRow,
  type Sql,
  type VectorIndex,
} from "@idx/core";
import { createTools, vectorLoader } from "../index.ts";
import { fakeDeps } from "./fake-deps.ts";

const details = (result: { details: unknown }) => result.details as Record<string, any>;

// Made-up listings; never real data.
type Row = ListingRow & { L_ListingID: string };
const row = (id: string, remarks: string): Row => ({
  L_ListingID: id, L_Address: `${id} Example Ave`, L_City: "Irvine", L_Zip: "90000", L_SystemPrice: 900_000,
  L_Keyword2: 3, LM_Dec_3: "2.0", LM_Int2_3: 1500, AssociationFee: null, PoolPrivateYN: null, ViewYN: null,
  PhotoCount: 10, DaysOnMarket: 5, YearBuilt: 1925, L_DisplayId: `MLS-${id}`, PreviousListPrice: null, L_Remarks: remarks,
});
const LISTINGS = [
  row("A1", "Charming craftsman bungalow with original woodwork. Call 555-123-4567."),
  row("A2", "Modern glass condo with a rooftop deck."),
];
const embedder = fakeEmbedder(32);

async function index(): Promise<VectorIndex> {
  const vectors = await checkedEmbed(embedder, LISTINGS.map((r) => r.L_Remarks!), "document");
  const matrix = new Float32Array(LISTINGS.length * embedder.dimensions);
  vectors.forEach((v, i) => matrix.set(v, i * embedder.dimensions));
  return { ids: LISTINGS.map((r) => r.L_ListingID), matrix, dimensions: embedder.dimensions, model: embedder.model };
}

/** fakeDeps plus listing vectors and a database that answers the semantic queries. */
async function semanticDeps() {
  const deps = fakeDeps(3);
  const ready = await index();
  const queries: Sql[] = [];
  const db: Db = {
    async query<T>(q: Sql) {
      queries.push(q);
      if (q.sql.includes("MATCH(")) return [] as T[];
      if (q.sql.includes("WHERE L_ListingID IN")) return LISTINGS.filter((r) => q.params.includes(r.L_ListingID)) as T[];
      if (q.sql.startsWith("SELECT L_ListingID AS listing_id")) return LISTINGS.map((r) => ({ listing_id: r.L_ListingID })) as T[];
      throw new Error(`unexpected query: ${q.sql}`);
    },
    close: async () => {},
  };
  return { ...deps, db, embedder, vectors: () => ready, options: { minScore: 0 }, queries };
}

const craftsman = {
  text: "charming craftsman with original woodwork in Irvine",
  attempt: 1,
  cities: [{ value: "Irvine", evidence: "Irvine" }],
  wishes: "charming craftsman with original woodwork",
};

describe("mls_semantic_search tool", () => {
  it("returns the cards, the cleaned remarks and the answer instruction", async () => {
    const result = await createTools(await semanticDeps(), "chat-a").mls_semantic_search.execute("t1", craftsman);
    expect(details(result).outcome).toBe("ok");
    expect(details(result).matches[0].listingId).toBe("A1");
    const content = JSON.parse(result.content[0].text);
    expect(content).toMatchObject({ outcome: "ok", matchedOn: "charming craftsman with original woodwork" });
    expect(content.text).toMatch(/^\*\*1\. A1 Example Ave/);
    expect(content.matches[0]).toEqual({ n: 1, remarks: expect.stringContaining("original woodwork") });
    expect(JSON.stringify(result)).not.toContain("555-123-4567");
    expect(content.instruction).toMatch(/Why it matched/);
    // OpenClaw grades any non-ok `status` in details as a failed tool call.
    expect(Object.hasOwn(details(result), "status")).toBe(false);
  });

  it("saves the filters, so the other tools keep working on this chat's search", async () => {
    const deps = await semanticDeps();
    await createTools(deps, "chat-a").mls_semantic_search.execute("t1", craftsman);
    expect(deps.store.get("chat-a")?.filters.cities?.[0].values).toEqual(["Irvine"]);
  });

  it("declines a sensitive wish without touching the database", async () => {
    const deps = await semanticDeps();
    const result = await createTools(deps, "chat-a").mls_semantic_search.execute("t1", { ...craftsman, wishes: "a safe neighborhood" });
    expect(details(result)).toMatchObject({ outcome: "declined", topic: "safety" });
    expect(JSON.parse(result.content[0].text).instruction).toMatch(/^Decline/);
    expect(deps.queries).toEqual([]);
  });

  it("searches on the rest of a mixed message and tells the model to decline the sensitive part", async () => {
    const result = await createTools(await semanticDeps(), "chat-a").mls_semantic_search.execute("t1", {
      ...craftsman,
      text: "charming craftsman with original woodwork in Irvine, in a safe neighborhood",
    });
    const content = JSON.parse(result.content[0].text);
    expect(content).toMatchObject({ outcome: "ok", declinedPart: "safety" });
    expect(content.instruction).toMatch(/^First decline that part/);
  });

  it("is unavailable when there are no listing vectors", async () => {
    const result = await createTools(fakeDeps(3), "chat-a").mls_semantic_search.execute("t1", craftsman);
    expect(details(result).outcome).toBe("unavailable");
    expect(JSON.parse(result.content[0].text).instruction).toMatch(/update_search/);
  });

  it("passes filter problems through with their issues, like update_search", async () => {
    const result = await createTools(await semanticDeps(), "chat-a").mls_semantic_search.execute("t1", {
      ...craftsman,
      text: "craftsman in Gotham",
      cities: [{ value: "Gotham", evidence: "Gotham" }],
    });
    const content = JSON.parse(result.content[0].text);
    expect(content.outcome).toBe("needs_retry");
    expect(content.issues.length).toBeGreaterThan(0);
  });

  it("checks quotes against the chat's latest real message", async () => {
    const messages = createMessageLog();
    messages.record("chat-a", "charming craftsman in Irvine");
    const result = await createTools(await semanticDeps(), "chat-a", messages).mls_semantic_search.execute("t1", {
      ...craftsman,
      cities: [{ value: "Tustin", evidence: "Tustin" }],
    });
    expect(details(result).outcome).toBe("needs_retry");
  });

  it("needs a session and reports a database failure like the other tools", async () => {
    expect(details(await createTools(await semanticDeps(), undefined).mls_semantic_search.execute("t1", craftsman))).toMatchObject({ error: "no_session" });
    const deps = await semanticDeps();
    deps.db.query = async () => {
      throw new Error("connect ECONNREFUSED 127.0.0.1:3306");
    };
    const failed = await createTools(deps, "chat-a").mls_semantic_search.execute("t1", craftsman);
    expect(details(failed)).toMatchObject({ error: "search_unavailable" });
    expect(JSON.stringify(failed)).not.toContain("ECONNREFUSED");
  });
});

describe("vectorLoader", () => {
  let dir: string;
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("is null while there is no vector file, without creating one, and loads it once it exists", async () => {
    dir = mkdtempSync(join(tmpdir(), "idx-vectors-"));
    const path = join(dir, "embeddings.sqlite");
    const load = vectorLoader(path, embedder.model, embedder.dimensions);
    expect(load()).toBeNull();
    const store = createVectorStore(path, embedder.model, embedder.dimensions);
    const [vector] = await checkedEmbed(embedder, ["a craftsman"], "document");
    store.put([{ id: "A1", hash: textHash("a craftsman"), vector }]);
    store.close();
    const first = load();
    expect(first?.ids).toEqual(["A1"]);
    expect(load()).toBe(first); // loaded once, then kept in memory
  });

  it("is null when the file holds vectors from another model", async () => {
    dir = mkdtempSync(join(tmpdir(), "idx-vectors-"));
    const path = join(dir, "embeddings.sqlite");
    const store = createVectorStore(path, embedder.model, embedder.dimensions);
    const [vector] = await checkedEmbed(embedder, ["a craftsman"], "document");
    store.put([{ id: "A1", hash: textHash("a craftsman"), vector }]);
    store.close();
    expect(vectorLoader(path, "gemini-embedding-001", 768)()).toBeNull();
  });
});
