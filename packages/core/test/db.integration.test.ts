// Runs against the local MySQL as the read-only agent user (corepack pnpm test:db).
// Skipped when the database is not reachable.
import { afterAll, describe, expect, it } from "vitest";
import {
  countListings,
  createDbCounter,
  createMemoryStore,
  loadVocabulary,
  showSoldComps,
  updateSearch,
  planNext,
  createDb,
  dbAvailable,
  embeddingSource,
  candidateIds,
  keywordRanking,
  listingsByIds,
  listingText,
  type EmbedListingRow,
  activeByType,
  citySales,
  dataWindow,
  buildReport,
  type MarketSaleRow,
  facetCounts,
  formatPage,
  listingsPage,
  PAGE_SIZE,
  priceAt,
  soldComps,
  summarizeComps,
  type ListingRow,
  type ResolvedFilters,
  type SoldRow,
  recommendCandidates,
  similarSales,
  similarSalesNear,
  sizeBand,
  tableColumns,
  topSoldCities,
  targetByAddress,
  targetById,
  targetByMls,
  type TargetRow,
} from "../src/index.ts";

const db = createDb();
const available = await dbAvailable(db);
afterAll(() => db.close());

describe.skipIf(!available)("database access", () => {
  it("connects as the read-only user", async () => {
    const [row] = await db.query<{ user: string }>({ sql: "SELECT CURRENT_USER() AS user", params: [] });
    expect(row.user).toContain("idx_user@localhost");
  });

  it("cannot write", async () => {
    await expect(
      db.query({ sql: "UPDATE rets_property SET L_City = L_City WHERE id = -1", params: [] }),
    ).rejects.toThrow(/command denied/);
  });

  it("sold index exists", async () => {
    const rows = await db.query({
      sql: "SELECT INDEX_NAME FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'california_sold' AND INDEX_NAME = ?",
      params: ["idx_sold_city_date"],
    });
    expect(rows.length).toBeGreaterThan(0);
  });
});

const irvine = { values: ["Irvine"], input: "Irvine", match: "exact" as const, activeListings: 1 };
const handbookSearch: ResolvedFilters = {
  cities: [irvine],
  types: ["Condominium"],
  minBeds: 3,
  maxPrice: 1_500_000,
  pool: { value: true, priority: "must" },
  sources: {},
};

async function total(f: ResolvedFilters): Promise<number> {
  const [row] = await db.query<{ total: number | string }>(countListings(f));
  return Number(row.total);
}

describe.skipIf(!available)("search queries on the real data", () => {
  it("the handbook search finds homes, cheapest first", async () => {
    const found = await total(handbookSearch);
    expect(found).toBeGreaterThan(0);
    const rows = await db.query<ListingRow>(listingsPage(handbookSearch, 1));
    expect(rows).toHaveLength(Math.min(found, PAGE_SIZE));
    const prices = rows.map((r) => Number(r.L_SystemPrice));
    expect(prices).toEqual([...prices].sort((a, b) => a - b));
    expect(formatPage(rows, 1, found)).toContain(", Irvine ");
  });

  it("a price limit narrows Irvine, and condos are the biggest type under it", async () => {
    const f: ResolvedFilters = { cities: [irvine], maxPrice: 1_200_000, sources: {} };
    const under = await total(f);
    expect(under).toBeGreaterThan(0);
    expect(under).toBeLessThan(await total({ cities: [irvine], sources: {} }));
    const types = await db.query<{ value: string; total: number | string }>(facetCounts(f, "type"));
    expect(types[0]).toMatchObject({ value: "Condominium" });
    expect(Number(types[0].total)).toBeGreaterThan(0);
    expect(Number(types[0].total)).toBeLessThanOrEqual(under);
  });

  it("reads a price at an offset", async () => {
    const all = await total({ cities: [irvine], sources: {} });
    const [row] = await db.query<{ price: number | string }>(priceAt({ cities: [irvine], sources: {} }, Math.floor(all / 2)));
    expect(Number(row.price)).toBeGreaterThan(0);
  });

  it("comps exclude future dates", async () => {
    const rows = await db.query<SoldRow>(soldComps({ sources: {} }));
    expect(rows.length).toBe(50);
    const today = new Date().toISOString().slice(0, 10);
    expect(rows.every((r) => (r.CloseDate ?? "") <= today)).toBe(true);
    expect(summarizeComps(rows).count).toBe(50);
  });
});

describe.skipIf(!available)("narrowing planner on the real data", () => {
  it("asks about the type for Irvine under $1.2M, condos first", async () => {
    const f: ResolvedFilters = { cities: [irvine], maxPrice: 1_200_000, sources: {} };
    const next = await planNext(f, createDbCounter(db));
    expect(next).toMatchObject({ action: "ask", total: await total(f), facet: "type" });
    const [top] = await db.query<{ value: string; total: number | string }>(facetCounts(f, "type"));
    expect(next.action === "ask" && next.options[0]).toEqual({ label: `Condominium (${top.total})`, total: Number(top.total) });
  });

  it("asks for a budget for all of Irvine, with real price points", async () => {
    const f: ResolvedFilters = { cities: [irvine], sources: {} };
    const next = await planNext(f, createDbCounter(db));
    expect(next).toMatchObject({ action: "ask", total: await total(f), facet: "price" });
    expect(next.action === "ask" && next.options).toHaveLength(3);
  });
});

describe.skipIf(!available)("handbook conversation on the real data", () => {
  it("narrows Irvine → budget → type and then shows cards", async () => {
    const deps = { store: createMemoryStore(), db, counter: createDbCounter(db), vocab: loadVocabulary() };
    const chat = "integration-chat";

    const first = await updateSearch(deps, chat, {
      text: "Find homes in Irvine",
      attempt: 1,
      cities: [{ value: "Irvine", evidence: "Irvine" }],
    });
    expect(first.next).toMatchObject({ action: "ask", facet: "price", total: await total({ cities: [irvine], sources: {} }) });

    const second = await updateSearch(deps, chat, {
      text: "Under $1.2M",
      attempt: 1,
      maxPrice: { value: 1_200_000, evidence: "Under $1.2M" },
    });
    expect(second.next).toMatchObject({
      action: "ask",
      facet: "type",
      total: await total({ cities: [irvine], maxPrice: 1_200_000, sources: {} }),
    });

    const third = await updateSearch(deps, chat, {
      text: "Single family with at least 3 beds",
      attempt: 1,
      types: [{ value: "SingleFamilyResidence", evidence: "Single family" }],
      minBeds: { value: 3, evidence: "at least 3 beds" },
    });
    expect(third.next?.action).toBe("show");
    expect(third.next && third.next.total).toBeLessThanOrEqual(20);
    expect(third.text).toContain("Irvine");
    expect(third.summary).toBe("3+ bed SingleFamilyResidence in Irvine, up to $1,200,000");

    const comps = await showSoldComps(deps, chat);
    expect(comps.summary?.count).toBeGreaterThan(0);
  });
});

describe.skipIf(!available)("market queries on the real data", () => {
  it("returns every Irvine sale with only the 8 market columns, none in the future", async () => {
    const started = performance.now();
    const rows = await db.query<MarketSaleRow>(citySales(["Irvine"]));
    expect(performance.now() - started).toBeLessThan(1000);
    expect(rows.length).toBeGreaterThan(1000);
    const today = new Date().toISOString().slice(0, 10);
    expect(rows.every((r) => r.CloseDate <= today)).toBe(true);
    expect(Object.keys(rows[0]).sort()).toEqual(
      ["CloseDate", "ClosePrice", "DaysOnMarket", "ListPrice", "LivingArea", "OriginalListPrice", "PostalCode", "PropertySubType"],
    );
    expect(typeof rows[0].ClosePrice).toBe("number");
  });

  it("uses the city/date index", async () => {
    const q = citySales(["Irvine"]);
    const [plan] = await db.query<{ key: string | null }>({ sql: `EXPLAIN ${q.sql}`, params: q.params });
    expect(plan.key).toBe("idx_sold_city_date");
  });

  it("active counts by type add up to the city's listing total", async () => {
    const rows = await db.query<{ type: string | null; total: number | string }>(activeByType(["Irvine"]));
    const sum = rows.reduce((n, r) => n + Number(r.total), 0);
    expect(sum).toBe(await total({ cities: [irvine], sources: {} }));
  });

  it("the data window ends no later than today", async () => {
    const [window] = await db.query<{ first: string; last: string }>(dataWindow());
    const today = new Date().toISOString().slice(0, 10);
    expect(window.first < window.last).toBe(true);
    expect(window.last <= today).toBe(true);
  });
});

describe.skipIf(!available)("market report on the real data", () => {
  it("a big city gets every section, with a trend and supply", async () => {
    const [window] = await db.query<{ first: string; last: string }>(dataWindow());
    const rows = await db.query<MarketSaleRow>(citySales(["Irvine"]));
    const active = await db.query<{ type: string | null; total: number }>(activeByType(["Irvine"]));
    const report = buildReport("Irvine", rows, active, window);
    expect(report.overall.sales).toBe(rows.length);
    expect(report.overall.medianSaleToListPct).toBeGreaterThan(90);
    expect(report.overall.medianSaleToListPct).toBeLessThan(110);
    expect(report.byType.length).toBeGreaterThan(1);
    expect(report.byZip.length).toBeGreaterThan(1);
    expect(report.byMonth.length).toBeGreaterThan(1);
    expect(report.change).not.toBeNull();
    expect(report.supply.monthsOfSupply).toBeGreaterThan(0);
  });
});

describe.skipIf(!available)("embedding source on the real data", () => {
  it("reads every listing once, and most have text to embed", async () => {
    const rows = await db.query<EmbedListingRow>(embeddingSource());
    const [{ total }] = await db.query<{ total: number }>({ sql: "SELECT COUNT(*) AS total FROM rets_property", params: [] });
    expect(rows).toHaveLength(Number(total));
    const withText = rows.filter((row) => listingText(row, "full") !== null).length;
    expect(withText / rows.length).toBeGreaterThan(0.9);
  });
});

describe.skipIf(!available)("semantic search queries on the real data", () => {
  const pasadena: ResolvedFilters = {
    cities: [{ values: ["Pasadena"], input: "Pasadena", match: "exact", activeListings: 1 }],
    sources: {},
  };

  it("candidate IDs match the listing count for the same filters", async () => {
    const ids = await db.query<{ listing_id: string }>(candidateIds(pasadena)!);
    const [{ total }] = await db.query<{ total: number }>(countListings(pasadena));
    expect(ids).toHaveLength(Number(total));
  });

  it("keyword ranking uses the remarks index, stays in the city and is best first", async () => {
    const started = performance.now();
    const ranked = await db.query<{ listing_id: string; score: number }>(keywordRanking(pasadena, "craftsman character", 20));
    expect(performance.now() - started).toBeLessThan(2000);
    expect(ranked.length).toBeGreaterThan(0);
    const scores = ranked.map((r) => Number(r.score));
    expect(scores).toEqual([...scores].sort((a, b) => b - a));
    const rows = await db.query<ListingRow & { L_ListingID: string }>(listingsByIds(ranked.map((r) => r.listing_id)));
    expect(new Set(rows.map((r) => r.L_City))).toEqual(new Set(["Pasadena"]));
    expect(new Set(rows.map((r) => r.L_ListingID))).toEqual(new Set(ranked.map((r) => r.listing_id)));
  });

  it("keyword ranking with no filters searches everything quickly", async () => {
    const started = performance.now();
    const ranked = await db.query<{ listing_id: string }>(keywordRanking({ sources: {} }, "ocean view", 50));
    expect(ranked).toHaveLength(50);
    expect(performance.now() - started).toBeLessThan(2000);
  });
});

describe.skipIf(!available)("target lookup on the real data", () => {
  it("finds a live listing by its ID, its MLS number and its street and city", async () => {
    const [sample] = await db.query<TargetRow>({
      sql: "SELECT L_ListingID, L_DisplayId, L_Address, L_City, L_Type_ FROM rets_property WHERE L_Address IS NOT NULL AND L_City IS NOT NULL ORDER BY id LIMIT 1 OFFSET 1000",
      params: [],
    });
    const byId = await db.query<TargetRow>(targetById(sample.L_ListingID));
    expect(byId[0]).toMatchObject({ L_ListingID: sample.L_ListingID, L_Type_: sample.L_Type_ });
    const byMls = await db.query<TargetRow>(targetByMls(sample.L_DisplayId!));
    expect(byMls.map((r) => r.L_ListingID)).toContain(sample.L_ListingID);
    const byAddress = await db.query<TargetRow>(targetByAddress(sample.L_Address!.toLowerCase(), [sample.L_City!.toUpperCase()], 4));
    expect(byAddress.map((r) => r.L_ListingID)).toContain(sample.L_ListingID);
  });
});

describe.skipIf(!available)("price check sales on the real data", () => {
  it("returns sales of that type, city and size band up to today, matching a separate count", async () => {
    const [sample] = await db.query<{ City: string; PropertySubType: string; LivingArea: number }>({
      sql: "SELECT City, PropertySubType, LivingArea FROM california_sold WHERE City IS NOT NULL AND PropertySubType IS NOT NULL AND LivingArea > 0 ORDER BY CloseDate DESC LIMIT 1 OFFSET 500",
      params: [],
    });
    const [min, max] = sizeBand(Number(sample.LivingArea));
    const rows = await db.query<{ ClosePrice: number; LivingArea: number; CloseDate: string | Date }>(
      similarSales([sample.City], sample.PropertySubType, min, max),
    );
    const [{ n }] = await db.query<{ n: number }>({
      sql: "SELECT COUNT(*) AS n FROM california_sold WHERE City = ? AND PropertySubType = ? AND LivingArea >= ? AND LivingArea <= ? AND ClosePrice > 0 AND CloseDate <= CURDATE()",
      params: [sample.City, sample.PropertySubType, min, max],
    });
    expect(rows.length).toBe(Number(n));
    expect(rows.length).toBeGreaterThan(0);
    for (const r of rows) expect(Number(r.LivingArea)).toBeGreaterThanOrEqual(min);
    for (const r of rows) expect(Number(r.LivingArea)).toBeLessThanOrEqual(max);
  });
});

describe.skipIf(!available)("recommendation candidates on the real data", () => {
  it("are all of the target's type and never the target", async () => {
    const [target] = await db.query<TargetRow>({
      sql: "SELECT L_ListingID, L_Type_ FROM rets_property WHERE L_Type_ = 'Condominium' ORDER BY id LIMIT 1 OFFSET 200",
      params: [],
    });
    const rows = await db.query<{ L_ListingID: string }>(recommendCandidates(target.L_Type_, target.L_ListingID));
    expect(rows.length).toBeGreaterThan(100);
    expect(rows.map((r) => r.L_ListingID)).not.toContain(target.L_ListingID);
    const ids = rows.slice(0, 500).map((r) => r.L_ListingID);
    const types = await db.query<{ L_Type_: string }>({
      sql: `SELECT DISTINCT L_Type_ FROM rets_property WHERE L_ListingID IN (${ids.map(() => "?").join(", ")})`,
      params: ids,
    });
    expect(types.map((t) => t.L_Type_)).toEqual(["Condominium"]);
  });
});

describe.skipIf(!available)("price check sales near a listing on the real data", () => {
  it("returns sales of that type and size band inside the box only, matching a separate count", async () => {
    const [sample] = await db.query<{ Latitude: number; Longitude: number; PropertySubType: string; LivingArea: number }>({
      sql: "SELECT Latitude, Longitude, PropertySubType, LivingArea FROM california_sold WHERE Latitude BETWEEN 32 AND 42 AND Longitude BETWEEN -124.5 AND -114 AND PropertySubType IS NOT NULL AND LivingArea > 0 ORDER BY CloseDate DESC LIMIT 1 OFFSET 700",
      params: [],
    });
    const [min, max] = sizeBand(Number(sample.LivingArea));
    const q = similarSalesNear(Number(sample.Latitude), Number(sample.Longitude), 3, sample.PropertySubType, min, max);
    const rows = await db.query<{ Latitude: number; Longitude: number }>(q);
    const [south, north, west, east] = q.params as number[];
    for (const r of rows) {
      expect(Number(r.Latitude)).toBeGreaterThanOrEqual(south);
      expect(Number(r.Latitude)).toBeLessThanOrEqual(north);
      expect(Number(r.Longitude)).toBeGreaterThanOrEqual(west);
      expect(Number(r.Longitude)).toBeLessThanOrEqual(east);
    }
    const [{ n }] = await db.query<{ n: number }>({
      sql: "SELECT COUNT(*) AS n FROM california_sold WHERE Latitude >= ? AND Latitude <= ? AND Longitude >= ? AND Longitude <= ? AND PropertySubType = ? AND LivingArea >= ? AND LivingArea <= ? AND ClosePrice > 0 AND CloseDate <= CURDATE()",
      params: [south, north, west, east, sample.PropertySubType, min, max],
    });
    expect(rows.length).toBe(Number(n));
    expect(rows.length).toBeGreaterThan(0);
  });
});

describe.skipIf(!available)("table columns on the real database", () => {
  it.each(["rets_property", "california_sold"] as const)("lists every column of %s, as the read-only user sees them", async (table) => {
    const columns = await db.query<{ name: string; type: string }>(tableColumns(table));
    const [{ n }] = await db.query<{ n: number }>({
      sql: "SELECT COUNT(*) AS n FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?",
      params: [table],
    });
    expect(columns.length).toBe(Number(n));
    expect(columns.length).toBeGreaterThan(10);
    expect(columns.every((c) => c.name && c.type)).toBe(true);
  });
});

describe.skipIf(!available)("top sold cities on the real database", () => {
  it("returns cities ordered by their number of sales", async () => {
    const rows = await db.query<{ city: string; sales: number }>(topSoldCities(5));
    expect(rows).toHaveLength(5);
    const counts = rows.map((r) => Number(r.sales));
    expect(counts).toEqual([...counts].sort((a, b) => b - a));
    expect(rows.every((r) => r.city.trim())).toBe(true);
  });
});
