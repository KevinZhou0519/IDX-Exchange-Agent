import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  createVectorStore,
  embeddingSource,
  fakeEmbedder,
  planEmbedding,
  runEmbedding,
  type EmbedListingRow,
  type Embedder,
} from "../src/index.ts";

// Made-up listings; never real data.
const listing = (id: string | null, remarks: string | null): EmbedListingRow => ({
  L_ListingID: id,
  L_Type_: "Condominium",
  L_City: "Sampleton",
  L_Keyword2: 2,
  LM_Dec_3: 2,
  LM_Int2_3: 1100,
  YearBuilt: 1999,
  L_Remarks: remarks,
});

const rows = [
  listing("A", "Sunny corner unit with a balcony."),
  listing("B", "Quiet courtyard views and an updated kitchen."),
  listing("C", "Walk to the beach, two parking spaces."),
];

const tempStore = (embedder: Embedder) =>
  createVectorStore(join(mkdtempSync(join(tmpdir(), "idx-embed-")), "embeddings.sqlite"), embedder.model, embedder.dimensions);

describe("embeddingSource", () => {
  it("reads every listing's text columns, in a stable order, with no user values", () => {
    const q = embeddingSource();
    expect(q.sql).toMatch(/^SELECT L_ListingID, L_Type_, L_City, L_Keyword2, LM_Dec_3, LM_Int2_3, YearBuilt, L_Remarks FROM rets_property ORDER BY id$/);
    expect(q.params).toEqual([]);
  });
});

describe("planEmbedding", () => {
  it("counts what it skips and why", () => {
    const plan = planEmbedding(
      [...rows, listing("A", "A repeat of A"), listing(null, "No ID"), listing("D", null), listing("E", "(949) 555-1234")],
      new Map(),
      "remarks",
    );
    expect(plan.toEmbed.map((item) => item.id)).toEqual(["A", "B", "C"]);
    expect(plan.toEmbed[0].text).toBe("Sunny corner unit with a balcony.");
    expect(plan).toMatchObject({ duplicateIds: 1, missingId: 1, emptyText: 2, unchanged: 0, toRemove: [] });
  });

  it("skips unchanged listings and removes ones that are gone", () => {
    const first = planEmbedding(rows, new Map(), "full");
    const stored = new Map(first.toEmbed.map((item) => [item.id, item.hash]));
    stored.set("GONE", "x");
    const edited = [rows[0], listing("B", "Now with a new roof."), rows[2]];
    const second = planEmbedding(edited, stored, "full");
    expect(second.toEmbed.map((item) => item.id)).toEqual(["B"]);
    expect(second).toMatchObject({ unchanged: 2, toRemove: ["GONE"] });
  });

  it("removes a stored listing whose text is now empty, since it can't be matched", () => {
    const first = planEmbedding(rows, new Map(), "full");
    const stored = new Map(first.toEmbed.map((item) => [item.id, item.hash]));
    const plan = planEmbedding([rows[0], listing("B", null), rows[2]], stored, "full");
    expect(plan).toMatchObject({ toEmbed: [], unchanged: 2, emptyText: 1, toRemove: ["B"] });
  });

  it("a format change re-embeds everything", () => {
    const first = planEmbedding(rows, new Map(), "full");
    const stored = new Map(first.toEmbed.map((item) => [item.id, item.hash]));
    expect(planEmbedding(rows, stored, "remarks").toEmbed).toHaveLength(3);
  });

  it("limit caps only what is embedded", () => {
    const plan = planEmbedding(rows, new Map([["GONE", "x"]]), "full", 2);
    expect(plan.toEmbed).toHaveLength(2);
    expect(plan.toRemove).toEqual(["GONE"]);
  });
});

describe("runEmbedding", () => {
  it("stores every planned vector, then a second run has nothing to do", async () => {
    const embedder = { ...fakeEmbedder(8), maxInputs: 2 };
    const store = tempStore(embedder);
    const progress: [number, number][] = [];
    const result = await runEmbedding(planEmbedding(rows, store.hashes(), "full"), embedder, store, (done, total) => progress.push([done, total]));
    expect(result).toEqual({ embedded: 3, removed: 0 });
    expect(progress).toEqual([[2, 3], [3, 3]]);
    expect(store.load().ids).toEqual(["A", "B", "C"]);
    expect(planEmbedding(rows, store.hashes(), "full").toEmbed).toEqual([]);
  });

  it("keeps finished batches when a later one fails, so a re-run only does the rest", async () => {
    const fake = { ...fakeEmbedder(8), maxInputs: 1 };
    let calls = 0;
    const flaky: Embedder = {
      ...fake,
      embed: async (texts, kind) => {
        if (++calls === 2) throw Object.assign(new Error("bad request"), { status: 400 });
        return fake.embed(texts, kind);
      },
    };
    const store = tempStore(fake);
    await expect(runEmbedding(planEmbedding(rows, store.hashes(), "full"), flaky, store)).rejects.toThrow(/bad request/);
    expect(store.load().ids).toEqual(["A"]);
    const rest = planEmbedding(rows, store.hashes(), "full");
    expect(rest.toEmbed.map((item) => item.id)).toEqual(["B", "C"]);
    await runEmbedding(rest, fake, store);
    expect(store.load().ids).toEqual(["A", "B", "C"]);
  });

  it("removes listings that are no longer active, after embedding", async () => {
    const embedder = fakeEmbedder(8);
    const store = tempStore(embedder);
    await runEmbedding(planEmbedding(rows, store.hashes(), "full"), embedder, store);
    const result = await runEmbedding(planEmbedding(rows.slice(0, 2), store.hashes(), "full"), embedder, store);
    expect(result).toEqual({ embedded: 0, removed: 1 });
    expect(store.load().ids).toEqual(["A", "B"]);
  });
});
