import { describe, expect, it } from "vitest";
import {
  buildKnowledgeBase,
  expandQuestion,
  fakeEmbedder,
  searchKnowledge,
  type KnowledgeChunk,
  type KnowledgeSource,
  type VectorIndex,
} from "../src/index.ts";

const chunk = (id: string, source: KnowledgeSource, text: string, names: string[] = []): KnowledgeChunk => ({
  id,
  source,
  title: text.split("\n")[0],
  text,
  names,
  embed: source !== "handbook",
});

const CHUNKS: KnowledgeChunk[] = [
  chunk("handbook:homes.Q_Rooms2", "handbook", "Handbook: homes.Q_Rooms2\nhomes.Q_Rooms2 (INT): Bedrooms total", ["q_rooms2", "homes.q_rooms2"]),
  chunk("handbook:sales.SoldAmount", "handbook", "Handbook: sales.SoldAmount\nsales.SoldAmount (DOUBLE): Final sale price", ["soldamount", "sales.soldamount"]),
  chunk("trestle:SoldAmount", "trestle", "Trestle field SoldAmount\nSoldAmount (Decimal 14.2): The amount the buyer paid.", ["soldamount"]),
  chunk("trestle:Outlook", "trestle", "Trestle field Outlook\nOutlook (Enum OutlookList): What can be seen from the home.", ["outlook"]),
  chunk("schema:sales", "schema", "Schema of sales (from the database)\nsales has 2 columns: SoldAmount (double), Town (varchar).", ["sales"]),
  chunk("primer:3", "primer", "Primer §3 Asking vs. Paid\nThe sale-to-list ratio divides what the buyer paid by the asking amount. A sale-to-list ratio above one means bidding."),
  chunk("primer:4", "primer", "Primer §4 Stage Four\nThe close of escrow: the last of the steps to close, when keys change hands and the deal is close to done."),
  chunk("primer:8", "primer", "Primer §8 Days on Market (DOM)\nDOM counts the days a home was listed. A low DOM means homes sell fast.", ["dom"]),
];

const ids = (hits: { id: string }[]) => hits.map((hit) => hit.id);

describe("searchKnowledge", () => {
  const kb = buildKnowledgeBase(CHUNKS, null);

  it("puts a piece named exactly in the question first", () => {
    const hits = searchKnowledge(kb, "What does Q_Rooms2 mean?", null);
    expect(hits[0]).toMatchObject({ id: "handbook:homes.Q_Rooms2", matchedBy: "name", text: CHUNKS[0].text });
  });

  it("returns every piece with that name, our table's before the standard's", () => {
    expect(ids(searchKnowledge(kb, "What is SoldAmount?", null)).slice(0, 2)).toEqual(["handbook:sales.SoldAmount", "trestle:SoldAmount"]);
    expect(searchKnowledge(kb, "What columns are in sales_?", null)[0]?.matchedBy).not.toBe("name");
    expect(searchKnowledge(kb, "What columns are in the table homes.Q_Rooms2?", null)[0].id).toBe("handbook:homes.Q_Rooms2");
  });

  it("finds a table's schema by the table name, but only a name written like one", () => {
    expect(searchKnowledge(kb, "List the SALES columns", null)[0]).toMatchObject({ id: "schema:sales", matchedBy: "name" });
    expect(searchKnowledge(kb, "how many sales are there", null).filter((hit) => hit.matchedBy === "name")).toEqual([]);
  });

  it("does not pin a field for a plain English word", () => {
    expect(searchKnowledge(kb, "Which homes have a nice outlook?", null).filter((hit) => hit.matchedBy === "name")).toEqual([]);
  });

  it("finds an abbreviation typed in lower case by keyword", () => {
    expect(searchKnowledge(kb, "what is dom", null)[0]).toMatchObject({ id: "primer:8", matchedBy: "search" });
  });

  it("bridges a synonym the documents don't use", () => {
    expect(expandQuestion("What is a list-to-close ratio?")).toContain("sale-to-list ratio");
    expect(expandQuestion("median days on market")).toContain("DOM");
    expect(searchKnowledge(kb, "What is a list-to-close ratio?", null)[0].id).toBe("primer:3");
  });

  it("joins vector matches with keyword matches, and the vectors never hold a handbook piece", async () => {
    const embedder = fakeEmbedder(32);
    const embedded = CHUNKS.filter((c) => c.embed);
    const vectors = await embedder.embed(embedded.map((c) => c.text), "document");
    const matrix = new Float32Array(embedded.length * 32);
    vectors.forEach((v, i) => matrix.set(v, i * 32));
    const index: VectorIndex = { ids: embedded.map((c) => c.id), matrix, dimensions: 32, model: embedder.model };
    const withVectors = buildKnowledgeBase(CHUNKS, index);
    // No word of the question is in any piece, so only the vector can find it.
    const hits = searchKnowledge(withVectors, "zzz qqq", vectors[embedded.findIndex((c) => c.id === "primer:8")]);
    expect(hits[0]).toMatchObject({ id: "primer:8", matchedBy: "search" });
    expect(ids(hits).some((id) => id.startsWith("handbook:"))).toBe(false);
  });

  it("returns at most `limit` pieces, none twice", () => {
    const hits = searchKnowledge(kb, "SoldAmount Q_Rooms2 sales sale-to-list ratio DOM escrow", null, 4);
    expect(hits).toHaveLength(4);
    expect(new Set(ids(hits)).size).toBe(4);
    expect(searchKnowledge(kb, "zzz", null)).toEqual([]);
  });
});

describe("searchKnowledge options", () => {
  const market = { ...chunk("market:old town", "market", "Market summary: Old Town\nSales from 2030-01-01: 10 homes sold. Median days on market 9."), names: ["old town"] };
  const kb = buildKnowledgeBase([...CHUNKS, market], null);

  it("returns a market summary only when the question names its city", () => {
    expect(ids(searchKnowledge(kb, "What did the market look like?", null, 8))).not.toContain("market:old town");
    expect(ids(searchKnowledge(kb, "What did the market look like?", null, 8, { marketNeedsCity: true }))).not.toContain("market:old town");
    expect(ids(searchKnowledge(kb, "What did the Old Town market look like?", null, 8, { marketNeedsCity: true }))[0]).toBe("market:old town");
    expect(ids(searchKnowledge(kb, "What did the market look like?", null, 8, { marketNeedsCity: false }))).toContain("market:old town");
  });

  it("can leave out keywords, vectors or synonyms", () => {
    const small = buildKnowledgeBase([chunk("primer:8", "primer", "DOM is the count.")], null);
    expect(ids(searchKnowledge(small, "average days on market", null))).toEqual(["primer:8"]);
    expect(ids(searchKnowledge(small, "average days on market", null, 4, { synonyms: false }))).toEqual([]);
    expect(ids(searchKnowledge(small, "DOM", null, 4, { keywords: false }))).toEqual([]);
  });

  it("ignores the query vector when vectors are off", () => {
    const index: VectorIndex = { ids: ["primer:8"], matrix: Float32Array.from([1, 0]), dimensions: 2, model: "m" };
    const withVectors = buildKnowledgeBase(CHUNKS, index);
    const vector = Float32Array.from([1, 0]);
    expect(ids(searchKnowledge(withVectors, "zzz", vector))).toEqual(["primer:8"]);
    expect(ids(searchKnowledge(withVectors, "zzz", vector, 4, { vectors: false }))).toEqual([]);
  });
});
