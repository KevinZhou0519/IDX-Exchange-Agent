import { describe, expect, it } from "vitest";
import {
  CARD_INDENT,
  cardNumberInMessage,
  milesBetween,
  createMemoryStore,
  priceCheckSentence,
  recommend,
  type Counter,
  type Db,
  type RecommendDeps,
  type Sql,
  type TargetRow,
  type VectorIndex,
} from "../src/index.ts";
import { fixtureVocab } from "./fixtures/vocab.ts";

// Made-up listings; never real data.
type Listing = TargetRow & { cosine: number | null };
const home = (id: string, over: Partial<Listing> = {}): Listing => ({
  L_ListingID: id,
  L_Type_: "SingleFamilyResidence",
  L_Address: `${id} Example Ave`,
  L_City: "Sampleton",
  L_Zip: "90000",
  L_SystemPrice: 1_000_000,
  L_Keyword2: 3,
  LM_Dec_3: "2.0",
  LM_Int2_3: 1500,
  AssociationFee: null,
  PoolPrivateYN: null,
  ViewYN: null,
  PhotoCount: 10,
  DaysOnMarket: 5,
  YearBuilt: 1950,
  L_DisplayId: `9${id.replace(/\D/g, "").padStart(8, "0")}`,
  PreviousListPrice: null,
  L_Remarks: `Made-up home ${id} with its own words about rooms number ${id} and a view of thing ${id}.`,
  cosine: 0.8,
  ...over,
});

const TARGET = home("T1", { L_Address: "12 Example Ln", L_Remarks: "Sunny cottage with a big garden, a red front door and a quiet reading nook.", cosine: 1 });

/** Description similarity to the target is set per listing with 2-number vectors: [cosine, rest]. */
function index(listings: Listing[]): VectorIndex {
  const withVectors = listings.filter((l) => l.cosine !== null);
  const matrix = new Float32Array(withVectors.length * 2);
  withVectors.forEach((l, i) => matrix.set([l.cosine!, Math.sqrt(Math.max(0, 1 - l.cosine! ** 2))], i * 2));
  return { ids: withVectors.map((l) => l.L_ListingID), matrix, dimensions: 2, model: "fake" };
}

const window = { first: "2026-03-18", last: "2026-09-17" };
const SALES = [500, 490, 510, 500, 505].map((perSqft) => ({ ClosePrice: perSqft * 1500, LivingArea: 1500, CloseDate: "2026-06-01" }));

type NearbySale = { ClosePrice: number; LivingArea: number; Latitude: number; Longitude: number };
function setup(listings: Listing[], { vectors = true, nearbySales = [] as NearbySale[], sales = SALES as object[] } = {}) {
  const queries: Sql[] = [];
  const db: Db = {
    async query<T>(q: Sql) {
      queries.push(q);
      if (q.sql.includes("WHERE L_ListingID = ?")) return listings.filter((l) => l.L_ListingID === q.params[0]) as T[];
      if (q.sql.includes("WHERE L_DisplayId = ?")) return listings.filter((l) => l.L_DisplayId === q.params[0]) as T[];
      if (q.sql.includes("L_ListingID <> ?")) {
        const typed = q.sql.includes("L_Type_ = ?");
        const [type, exclude] = typed ? q.params : [null, q.params[0]];
        return listings.filter((l) => l.L_ListingID !== exclude && (!typed || l.L_Type_ === type)) as T[];
      }
      if (q.sql.includes("WHERE L_ListingID IN")) return listings.filter((l) => q.params.includes(l.L_ListingID)) as T[];
      if (q.sql.includes("FROM california_sold") && q.sql.includes("MIN(CloseDate)")) return [window] as T[];
      if (q.sql.includes("Latitude BETWEEN")) return nearbySales as T[];
      if (q.sql.includes("FROM california_sold")) return sales as T[];
      throw new Error(`unexpected query: ${q.sql}`);
    },
    close: async () => {},
  };
  const counter: Counter = { count: async () => 0, facet: async () => [], priceQuartiles: async () => [0, 0, 0] };
  const vectorIndex = index(listings);
  const deps: RecommendDeps = { store: createMemoryStore(), db, counter, vocab: fixtureVocab, vectors: () => (vectors ? vectorIndex : null) };
  deps.store.saveShown("chat", [{ n: 1, listingId: listings[0].L_ListingID }]);
  return { deps, queries };
}

const ids = (result: Awaited<ReturnType<typeof recommend>>) => result.matches?.map((m) => m.listingId);

describe("recommend", () => {
  it("ranks by total points, then description points", async () => {
    const { deps } = setup([
      TARGET,
      home("A1", { cosine: 0.95 }), // 60 + 40 = 100
      home("A2", { cosine: 0.875 }), // 60 + 20 = 80
      home("A3", { L_City: "Otherville", L_Keyword2: 4, L_SystemPrice: 1_100_000, cosine: 0.95 }), // 12 + 10 + 40 = 62
      home("A4", { L_City: "Otherville", cosine: 0.95 }), // 45 + 40 = 85
    ]);
    const result = await recommend(deps, "chat", { listing: "1" });
    expect(result.outcome).toBe("ok");
    expect(ids(result)).toEqual(["A1", "A4", "A2", "A3"]);
    expect(result.matches![0].points).toEqual({ price: 20, beds: 15, city: 15, sqft: 10, description: 40, total: 100 });
    expect(result.matches![0].because).toEqual(["same city", "3 beds", "price within 4%", "size within 300 sq ft", "similar description"]);
    expect(result.text).toMatch(/^\*\*1\. A1 Example Ave/);
    // Indented like the card's other lines, so WhatsApp keeps it under the card.
    expect(result.matches![0].card).toContain(`\n${CARD_INDENT}Similar because: same city, 3 beds`);
  });

  it("breaks a tie in total points by description points", async () => {
    const { deps } = setup([
      TARGET,
      home("B1", { cosine: 0.875 }), // 60 + 20 = 80
      home("B2", { L_SystemPrice: 1_280_000, cosine: 0.95 }), // 28% away: 0 price points, within the cap; 40 + 40 = 80
    ]);
    const result = await recommend(deps, "chat", { listing: "1" });
    expect(result.matches!.map((m) => m.points.total)).toEqual([80, 80]);
    expect(ids(result)).toEqual(["B2", "B1"]);
  });

  it("only recommends homes of the target's type", async () => {
    const { deps } = setup([TARGET, home("C1", { L_Type_: "Condominium", cosine: 0.95 }), home("C2")]);
    expect(ids(await recommend(deps, "chat", { listing: "1" }))).toEqual(["C2"]);
  });

  it("never recommends the target, its relisting at the same address, or a copy of its description", async () => {
    const { deps } = setup([
      TARGET,
      home("D1", { L_Address: "12 example ln", cosine: 0.99 }), // same home, new ID
      home("D2", { L_Remarks: TARGET.L_Remarks + " Two-car garage.", cosine: 0.99 }), // same text, new ID
      home("D3"),
    ]);
    expect(ids(await recommend(deps, "chat", { listing: "1" }))).toEqual(["D3"]);
  });

  it("shows two near-identical listings once", async () => {
    const words = "Bright bungalow with oak floors, a wide porch, a fig tree and a sunny kitchen.";
    const { deps } = setup([TARGET, home("E1", { L_Remarks: words, cosine: 0.95 }), home("E2", { L_Remarks: words, cosine: 0.94 }), home("E3")]);
    expect(ids(await recommend(deps, "chat", { listing: "1" }))).toEqual(["E1", "E3"]);
  });

  it("returns 5 at most, and as many as exist when fewer", async () => {
    const many = setup([TARGET, ...Array.from({ length: 8 }, (_, i) => home(`F${i + 1}`))]);
    expect((await recommend(many.deps, "chat", { listing: "1" })).matches).toHaveLength(5);
    const few = setup([TARGET, home("G1"), home("G2")]);
    expect((await recommend(few.deps, "chat", { listing: "1" })).matches).toHaveLength(2);
  });

  it("matches on the facts only when there are no listing vectors", async () => {
    const { deps } = setup([TARGET, home("H1", { cosine: 0.95 })], { vectors: false });
    const result = await recommend(deps, "chat", { listing: "1" });
    expect(result.factsOnly).toBe(true);
    expect(result.matches![0].points.description).toBe(0);
    expect(result.instruction).toMatch(/facts only/i);
  });

  it("matches on the facts only when the target has no description vector", async () => {
    const { deps } = setup([{ ...TARGET, cosine: null }, home("H2", { cosine: 0.95 })]);
    expect((await recommend(deps, "chat", { listing: "1" })).factsOnly).toBe(true);
  });

  it("considers every type when the target has none, and says so", async () => {
    const { deps } = setup([{ ...TARGET, L_Type_: null }, home("I1", { L_Type_: "Condominium" })]);
    const result = await recommend(deps, "chat", { listing: "1" });
    expect(ids(result)).toEqual(["I1"]);
    expect(result.instruction).toMatch(/no home type/i);
    expect(result.priceCheck).toEqual({ outcome: "missing", field: "type" });
  });

  it("saves the matches as the last cards shown, so 'more like the third one' works next", async () => {
    const { deps } = setup([TARGET, home("J1", { cosine: 0.95 }), home("J2", { cosine: 0.9 })]);
    await recommend(deps, "chat", { listing: "1" });
    expect(deps.store.getShown("chat")).toEqual([
      { n: 1, listingId: "J1" },
      { n: 2, listingId: "J2" },
    ]);
  });

  it("tells the model how to quote descriptions and to give only the price check when that is all they asked", async () => {
    const { deps } = setup([TARGET, home("P1")]);
    const { instruction } = await recommend(deps, "chat", { listing: "1" });
    expect(instruction).toMatch(/copied exactly from that listing's `remarks`/);
    expect(instruction).toMatch(/Never quote remarks about who lives nearby/);
    expect(instruction).toMatch(/only whether .* priced fairly.*only `priceCheckText`/);
  });

  it("adds a price check, written out in code", async () => {
    const { deps } = setup([{ ...TARGET, L_SystemPrice: 795_000 }, home("K1")]);
    const result = await recommend(deps, "chat", { listing: "1" });
    expect(result.priceCheck).toMatchObject({ outcome: "ok", sales: 5, askingPerSqft: 530, medianPerSqft: 500, diffPct: 6, direction: "above" });
    expect(result.priceCheckText).toBe(
      "Price check: 12 Example Ln is asking $530 per sq ft, about 6% above the typical $500 per sq ft of 5 similar homes " +
        "sold in Sampleton (March 18 – September 17, 2026). This is market data, not an appraisal.",
    );
  });

  it("compares the features of the same sold homes, measured facts only", async () => {
    const plain = SALES.map((s) => ({ ...s, PoolPrivateYN: "", ViewYN: "", YearBuilt: 1990, LotSizeSquareFeet: 5000, AssociationFee: 0 }));
    const target = { ...TARGET, L_SystemPrice: 795_000, PoolPrivateYN: "1", YearBuilt: 1975, AssociationFee: 0 };
    const { deps } = setup([target, home("K1")], { sales: plain });
    const result = await recommend(deps, "chat", { listing: "1" });
    expect(result.priceCheckText).toContain("Advantages, compared with those 5 homes:\n• Private pool: none of the 5 had one");
    expect(result.priceCheckText).toContain("Disadvantages:\n• Older: built 1975; typical was 1990");
    expect(result.priceCheckText).toMatch(/This is market data, not an appraisal\.$/);
  });

  it("uses every spelling of the target's city, for the price check and for same-city points", async () => {
    const target = { ...TARGET, L_City: "29 Palms" };
    const { deps, queries } = setup([target, home("L1", { L_City: "Twentynine Palms" })]);
    const result = await recommend(deps, "chat", { listing: "1" });
    const sales = queries.find((q) => q.sql.includes("FROM california_sold") && q.sql.includes("City IN"))!;
    expect(sales.params.slice(0, 2)).toEqual(["29 Palms", "Twentynine Palms"]);
    expect(result.matches![0].points.city).toBe(15);
  });

  it("declines the sensitive part of the message and still recommends", async () => {
    const { deps } = setup([TARGET, home("M1")]);
    const result = await recommend(deps, "chat", { listing: "1" }, "more like the first one but in a safer area");
    expect(result).toMatchObject({ outcome: "ok", declinedPart: "safety" });
    expect(result.instruction).toMatch(/^First decline that part/);
  });

  it("says when no other home of that type is for sale", async () => {
    const { deps } = setup([TARGET, home("N1", { L_Type_: "Condominium" })]);
    const result = await recommend(deps, "chat", { listing: "1" });
    expect(result.outcome).toBe("no_matches");
    expect(deps.store.getShown("chat")).toEqual([{ n: 1, listingId: "T1" }]);
  });

  it("passes on a lookup that needs the user", async () => {
    const { deps } = setup([TARGET, home("O1")]);
    expect((await recommend(deps, "chat", { listing: "7" })).outcome).toBe("needs_listing");
    expect((await recommend(deps, "chat", {})).outcome).toBe("needs_listing");
    expect((await recommend(deps, "chat", null)).outcome).toBe("needs_listing");
  });
});

describe("priceCheckSentence", () => {
  const ok = { outcome: "ok", sales: 12, askingPerSqft: 501, medianPerSqft: 500, diffPct: 0, from: "2025-12-01", to: "2026-03-03" } as const;

  it("says about the same under 2%, and gives both years when the dates span two", () => {
    expect(priceCheckSentence({ ...ok, direction: "about" }, "12 Example Ln", "Sampleton")).toBe(
      "Price check: 12 Example Ln is asking $501 per sq ft, about the same as the typical $500 per sq ft of 12 similar homes " +
        "sold in Sampleton (December 1, 2025 – March 3, 2026). This is market data, not an appraisal.",
    );
  });

  it("adds the advantages and disadvantages before the appraisal note", () => {
    const features = { advantages: ["Private pool: none of the 12 had one"], disadvantages: ["Higher HOA: $399/mo; typical was $190/mo"] };
    expect(priceCheckSentence({ ...ok, direction: "about", features }, "12 Example Ln", "Sampleton")).toBe(
      "Price check: 12 Example Ln is asking $501 per sq ft, about the same as the typical $500 per sq ft of 12 similar homes " +
        "sold in Sampleton (December 1, 2025 – March 3, 2026).\n\n" +
        "Advantages, compared with those 12 homes:\n• Private pool: none of the 12 had one\n\n" +
        "Disadvantages:\n• Higher HOA: $399/mo; typical was $190/mo\n\n" +
        "This is market data, not an appraisal.",
    );
  });

  it("says below without a minus sign", () => {
    expect(priceCheckSentence({ ...ok, askingPerSqft: 480, diffPct: -4, direction: "below" }, "12 Example Ln", "Sampleton")).toMatch(
      /asking \$480 per sq ft, about 4% below the typical \$500/,
    );
  });

  it("says when too few similar homes sold, or a fact is missing", () => {
    expect(priceCheckSentence({ outcome: "too_few", sales: 1 }, "12 Example Ln", "Sampleton")).toBe(
      "Price check: only 1 similar home has sold in Sampleton in the data, too few to compare its price with.",
    );
    expect(priceCheckSentence({ outcome: "missing", field: "size" }, "12 Example Ln", "Sampleton")).toBe(
      "Price check: not available, because the listing has no size listed.",
    );
  });
});

describe("cardNumberInMessage", () => {
  it.each([
    ["more like the twelfth one", 12],
    ["more like the second one", 2],
    ["anything like the 3rd home?", 3],
    ["similar to number 4", 4],
    ["homes like #5", 5],
    ["like card 7 please", 7],
    ["the first one but cheaper", 1],
  ])("%s → %i", (text, n) => {
    expect(cardNumberInMessage(text)).toBe(n);
  });

  it.each([
    ["first-time buyer, homes like 12 Example Ln"],
    ["3 bed homes like MLS# 123456789"],
    ["more like the second one, but cheaper than the first one"],
    ["homes like this one"],
    [""],
  ])("%s → null", (text) => {
    expect(cardNumberInMessage(text)).toBeNull();
  });
});

describe("recommend uses the card number the user said", () => {
  it("over a different number the model sent", async () => {
    const { deps } = setup([TARGET, home("Q1"), home("Q2")]);
    deps.store.saveShown("chat", [{ n: 1, listingId: "T1" }, { n: 2, listingId: "Q1" }]);
    const result = await recommend(deps, "chat", { listing: "1", text: "more like the second one" });
    expect(result.target?.listingId).toBe("Q1");
  });

  it("from the real message when there is one", async () => {
    const { deps } = setup([TARGET, home("Q1"), home("Q2")]);
    // Only card 1 shown: "the twelfth one" must not be swapped for a card that exists.
    const result = await recommend(deps, "chat", { listing: "1", text: "more like that one" }, "more like the twelfth one");
    expect(result.outcome).toBe("needs_listing");
  });

  it("leaves an MLS number or address alone", async () => {
    const { deps } = setup([TARGET, home("Q1")]);
    const result = await recommend(deps, "chat", { listing: TARGET.L_DisplayId!, text: "like the second one, MLS# " + TARGET.L_DisplayId });
    expect(result.target?.listingId).toBe("T1");
  });
});

describe("recommend keeps to 30% of the target's price when it can", () => {
  const near = (id: string) => home(id, { L_SystemPrice: 1_200_000 }); // 5 + 15 + 15 + 10 + 0 = 45
  const cheapAlike = (id: string) => home(id, { L_SystemPrice: 500_000, cosine: 0.95 }); // 0 + 15 + 15 + 10 + 40 = 80

  it("leaves out a higher-scoring home at half the price when 5 are within 30%", async () => {
    const { deps } = setup([TARGET, cheapAlike("R0"), ...["R1", "R2", "R3", "R4", "R5"].map(near)]);
    expect(ids(await recommend(deps, "chat", { listing: "1" }))).toEqual(["R1", "R2", "R3", "R4", "R5"]);
  });

  it("fills the rest by score when fewer than 5 are within 30%", async () => {
    const { deps } = setup([TARGET, cheapAlike("S0"), cheapAlike("S9"), near("S1"), near("S2")]);
    expect(ids(await recommend(deps, "chat", { listing: "1" }))).toEqual(["S1", "S2", "S0", "S9"]);
  });
});

describe("recommend in a big city", () => {
  it("counts the same ZIP, not just the same city, as the same place", async () => {
    const target = { ...TARGET, L_City: "Los Angeles", L_Zip: "90045" };
    const { deps } = setup([target, home("Z1", { L_City: "Los Angeles", L_Zip: "90045" }), home("Z2", { L_City: "Los Angeles", L_Zip: "90016" })]);
    const result = await recommend(deps, "chat", { listing: "1" });
    expect(result.matches!.map((m) => [m.listingId, m.points.city])).toEqual([["Z1", 15], ["Z2", 0]]);
    expect(result.matches![0].because[0]).toBe("same ZIP");
  });

  it("keeps same city in a smaller city", async () => {
    const target = { ...TARGET, L_City: "Irvine", L_Zip: "92618" };
    const { deps } = setup([target, home("Z3", { L_City: "Irvine", L_Zip: "92620" })]);
    expect((await recommend(deps, "chat", { listing: "1" })).matches![0].because[0]).toBe("same city");
  });
});

describe("price check by distance", () => {
  // A made-up point; one degree of latitude is about 69 miles.
  const here = { LMD_MP_Latitude: 34.0, LMD_MP_Longitude: -118.0 };
  const soldAt = (miles: number, perSqft: number, n: number): NearbySale[] =>
    Array.from({ length: n }, () => ({ ClosePrice: perSqft * 1500, LivingArea: 1500, Latitude: 34.0 + miles / 69.05, Longitude: -118.0 }));
  const target = { ...TARGET, ...here, L_SystemPrice: 795_000 }; // $530 per sq ft

  it("uses similar homes sold within 1 mile when there are 10, and says so", async () => {
    const { deps } = setup([target, home("V1")], { nearbySales: [...soldAt(0.5, 520, 10), ...soldAt(2.5, 300, 10)] });
    const result = await recommend(deps, "chat", { listing: "1" });
    expect(result.priceCheck).toMatchObject({ outcome: "ok", sales: 10, medianPerSqft: 520, area: { miles: 1, city: "Sampleton" } });
    expect(result.priceCheckText).toMatch(/of 10 similar homes sold within 1 mile \(/);
  });

  it("widens to 2 miles when 1 mile has fewer than 10", async () => {
    const { deps } = setup([target, home("V2")], { nearbySales: [...soldAt(0.5, 520, 6), ...soldAt(1.5, 540, 6)] });
    const result = await recommend(deps, "chat", { listing: "1" });
    expect(result.priceCheck).toMatchObject({ outcome: "ok", sales: 12, area: { miles: 2 } });
    expect(result.priceCheckText).toMatch(/sold within 2 miles \(/);
  });

  it("uses the whole city when 3 miles still has fewer than 10", async () => {
    const { deps } = setup([target, home("V3")], { nearbySales: soldAt(0.5, 520, 4) });
    const result = await recommend(deps, "chat", { listing: "1" });
    expect(result.priceCheck).toMatchObject({ outcome: "ok", sales: 5, medianPerSqft: 500, area: { city: "Sampleton" } });
    expect(result.priceCheckText).toMatch(/of 5 similar homes sold in Sampleton \(/);
  });

  it.each([
    ["no coordinates", { LMD_MP_Latitude: null, LMD_MP_Longitude: null }],
    ["coordinates outside California", { LMD_MP_Latitude: 81, LMD_MP_Longitude: 119.4 }],
  ])("uses the whole city for a listing with %s, without reading nearby sales", async (_, coordinates) => {
    const { deps, queries } = setup([{ ...target, ...coordinates }, home("V4")], { nearbySales: soldAt(0.5, 520, 12) });
    const result = await recommend(deps, "chat", { listing: "1" });
    expect(queries.some((q) => q.sql.includes("Latitude BETWEEN"))).toBe(false);
    expect(result.priceCheck).toMatchObject({ outcome: "ok", sales: 5 });
  });
});

describe("milesBetween", () => {
  it("measures a known distance", () => {
    expect(milesBetween({ lat: 34.0, lon: -118.0 }, { lat: 34.0 + 1 / 69.05, lon: -118.0 })).toBeCloseTo(1, 2);
    // Downtown Los Angeles to downtown San Diego, about 111 miles as the crow flies.
    expect(milesBetween({ lat: 34.0522, lon: -118.2437 }, { lat: 32.7157, lon: -117.1611 })).toBeCloseTo(111, -1);
  });
});

describe("listings without an address", () => {
  it("are not taken for relistings of a target that has no address either", async () => {
    const target = { ...TARGET, L_Address: null };
    const { deps } = setup([target, home("N1", { L_Address: null }), home("N2", { L_Address: "" })]);
    const result = await recommend(deps, "chat", { listing: "1" });
    expect(result.matches!.map((m) => m.listingId).sort()).toEqual(["N1", "N2"]);
  });
});
