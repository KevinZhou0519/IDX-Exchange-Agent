import { describe, expect, it } from "vitest";
import { KEEP_CARDS, createMemoryStore, detailsById, listingDetails, type Counter, type Db, type Sql } from "../src/index.ts";
import { fixtureVocab } from "./fixtures/vocab.ts";

// Made-up listings.
const row = (id: string, over: Record<string, unknown> = {}) => ({
  L_ListingID: id,
  L_Address: `${id} Example Ln`,
  L_City: "Sampleton",
  L_Zip: "90000",
  L_SystemPrice: 1_000_000,
  L_Keyword2: 3,
  LM_Dec_3: "2.0",
  LM_Int2_3: 1500,
  AssociationFee: 0,
  PoolPrivateYN: "1",
  ViewYN: "",
  PhotoCount: 10,
  DaysOnMarket: 5,
  YearBuilt: 1979,
  L_DisplayId: `90000000${id.slice(-1)}`,
  PreviousListPrice: null,
  L_Remarks: "Single story home on a big lot.",
  L_Type_: "SingleFamilyResidence",
  LotSizeSquareFeet: 8000,
  StoriesTotal: 1,
  GarageYN: "1",
  AttachedGarageYN: "1",
  FireplaceYN: "1",
  ...over,
});
const LISTINGS = [row("A1"), row("A2")];

function setup() {
  const queries: Sql[] = [];
  const db: Db = {
    async query<T>(q: Sql) {
      queries.push(q);
      if (q.sql.includes("WHERE L_ListingID = ?")) return LISTINGS.filter((l) => l.L_ListingID === q.params[0]) as T[];
      if (q.sql.includes("WHERE L_DisplayId = ?")) return LISTINGS.filter((l) => l.L_DisplayId === q.params[0]) as T[];
      if (q.sql.includes("L_Address LIKE")) return [] as T[];
      throw new Error(`unexpected query: ${q.sql}`);
    },
    close: async () => {},
  };
  const counter: Counter = { count: async () => 0, facet: async () => [], priceQuartiles: async () => [0, 0, 0] };
  const deps = { store: createMemoryStore(), db, counter, vocab: fixtureVocab };
  deps.store.saveShown("chat", [
    { n: 1, listingId: "A1" },
    { n: 2, listingId: "A2" },
  ]);
  return { deps, queries };
}

describe("listingDetails", () => {
  it("shows the card the user picked, with its number, and offers the next step", async () => {
    const { deps } = setup();
    const result = await listingDetails(deps, "chat", { listing: "2", text: "tell me more about the second one" });
    expect(result.outcome).toBe("ok");
    expect(result.text).toMatch(/^\*\*2\. A2 Example Ln, Sampleton 90000\*\*\n/);
    expect(result.text).toContain("Home: Single family · 1 story · built 1979 · attached garage");
    expect(result.instruction).toContain(KEEP_CARDS);
    expect(result.instruction).toMatch(/price check.*homes like this one/i);
  });

  it("takes the card number the user said over the model's", async () => {
    const { deps } = setup();
    const result = await listingDetails(deps, "chat", { listing: "1", text: "x" }, "tell me more about the second one");
    expect(result.text).toMatch(/^\*\*2\. A2 Example Ln/);
  });

  it("finds a listing by MLS number, without a card number", async () => {
    const { deps } = setup();
    const result = await listingDetails(deps, "chat", { listing: "MLS `900000001`", text: "details on that one" });
    expect(result.text).toMatch(/^\*\*A1 Example Ln, Sampleton 90000\*\*\n/);
  });

  it("asks which listing when it can't tell, and says when there is none", async () => {
    const { deps } = setup();
    expect((await listingDetails(deps, "chat", { listing: "", text: "tell me more" })).outcome).toBe("needs_listing");
    expect((await listingDetails(deps, "chat", { listing: "MLS 900000009", text: "x" })).outcome).toBe("not_found");
  });
});

describe("detailsById", () => {
  it("reads the card columns plus lot, type, stories, garage and fireplace", () => {
    const q = detailsById("A1");
    expect(q.params).toEqual(["A1"]);
    for (const column of ["L_Remarks", "L_Type_", "LotSizeSquareFeet", "StoriesTotal", "GarageYN", "AttachedGarageYN", "FireplaceYN"]) expect(q.sql).toContain(column);
    expect(q.sql).toMatch(/WHERE L_ListingID = \?$/);
  });
});
