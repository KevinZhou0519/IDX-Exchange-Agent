import { describe, expect, it } from "vitest";
import { createMemoryStore, findTarget, searchKey, type Counter, type Db, type ResolvedFilters, type SearchDeps, type Sql, type TargetRow } from "../src/index.ts";
import { fixtureVocab } from "./fixtures/vocab.ts";

// Made-up listings; never real data.
const row = (id: string, address: string, city: string, mls: string): TargetRow => ({
  L_ListingID: id,
  L_Type_: "SingleFamilyResidence",
  L_Address: address,
  L_City: city,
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
  L_DisplayId: mls,
  PreviousListPrice: null,
  L_Remarks: "A made-up home.",
});

const TABLE: TargetRow[] = [
  row("A1", "12 Example Ln", "Sampleton", "100000001"),
  row("A1", "12 Example Ln", "Sampleton", "100000001"), // the same listing stored twice
  row("A2", "40 Oak St", "Sampleton", "100000002"),
  row("A3", "40 Oak St", "Otherville", "100000003"),
  row("A4", "7 Elm Ave", "Sampleton", "100000004"),
  row("A5", "7 Elm Ave Unit 2", "Sampleton", "100000005"),
  row("A6", "7 Elm Ave Unit 3", "Sampleton", "100000006"),
  row("A7", "7 Elm Ave Unit 4", "Sampleton", "100000007"),
  row("A8", "3 Desert Rd", "29 Palms", "100000008"),
  row("A9", "5 Coast Hwy", "Sampleca", "100000009"),
];

/** Answers the three lookup queries from TABLE, the way MySQL would (case-insensitive). */
function fakeDb(): Db {
  return {
    async query<T>(q: Sql) {
      const lower = (v: unknown) => String(v).toLowerCase();
      if (q.sql.includes("WHERE L_ListingID = ?")) return TABLE.filter((r) => r.L_ListingID === q.params[0]) as T[];
      if (q.sql.includes("WHERE L_DisplayId = ?")) return TABLE.filter((r) => r.L_DisplayId === q.params[0]) as T[];
      if (q.sql.includes("ORDER BY L_SystemPrice ASC, id ASC LIMIT ? OFFSET ?")) {
        const offset = Number(q.params.at(-1));
        return [...new Map(TABLE.map((r) => [r.L_ListingID, r])).values()].slice(offset, offset + Number(q.params.at(-2))) as T[];
      }
      if (q.sql.includes("L_Address LIKE ?")) {
        const street = lower(q.params[0]).replace(/^%|%$/g, "").replace(/\\([%_\\])/g, "$1");
        const cities = q.sql.includes("L_City IN") ? q.params.slice(1, -1).map(lower) : q.sql.includes("L_City = ?") ? [lower(q.params[1])] : null;
        const limit = Number(q.params.at(-1));
        return TABLE.filter((r) => lower(r.L_Address).includes(street) && (cities === null || cities.includes(lower(r.L_City)))).slice(0, limit) as T[];
      }
      throw new Error(`unexpected query: ${q.sql}`);
    },
    close: async () => {},
  };
}

const counter: Counter = { count: async () => 0, facet: async () => [], priceQuartiles: async () => [0, 0, 0] };
const setup = (): SearchDeps => ({ store: createMemoryStore(), db: fakeDb(), counter, vocab: fixtureVocab });
const shown = (first: number, ids: string[], search?: ResolvedFilters) =>
  ids.map((listingId, i) => ({ n: first + i, listingId, ...(search ? { search: searchKey(search) } : {}) }));
const SEARCH: ResolvedFilters = { sources: {} };

describe("findTarget by card number", () => {
  it("finds the listing on that card among the last cards shown", async () => {
    const deps = setup();
    deps.store.saveShown("chat", shown(1, ["A4", "A2", "A1"]));
    const found = await findTarget(deps, "chat", "2");
    expect(found).toMatchObject({ outcome: "ok", target: { L_ListingID: "A2" } });
  });

  it("asks instead of guessing when, on page 2, the number is below the cards shown (result 2, or the second card?)", async () => {
    const deps = setup();
    deps.store.save("chat", { sources: {} });
    deps.store.saveShown("chat", shown(6, ["A1", "A2", "A3", "A4", "A5"]));
    const found = await findTarget(deps, "chat", "2");
    expect(found.outcome).toBe("needs_listing");
    expect(found.outcome === "needs_listing" && found.reason).toMatch(/6–10/);
  });

  it("asks when no cards have been shown in this chat, without fetching cards the user hasn't seen", async () => {
    const found = await findTarget(setup(), "chat", "1");
    expect(found.outcome).toBe("needs_listing");
    expect(found.outcome === "needs_listing" && found.reason).toMatch(/Do not call show_listings or mls_recommend again until the user answers/);
  });

  it("reads a number past the last cards as that result of the saved search, in the order cards are shown", async () => {
    const deps = setup();
    deps.store.save("chat", SEARCH);
    deps.store.saveShown("chat", shown(1, ["A1", "A2", "A3", "A4", "A5"], SEARCH));
    // "Showing 1–5 of 7", then "more like the seventh one".
    expect(await findTarget(deps, "chat", "7")).toMatchObject({ outcome: "ok", target: { L_ListingID: "A7" } });
  });

  it("asks when the last cards came from recommendations or a description search, not the saved search", async () => {
    const deps = setup();
    deps.store.save("chat", SEARCH);
    deps.store.saveShown("chat", shown(1, ["A1", "A2", "A3", "A4", "A5"]));
    const found = await findTarget(deps, "chat", "7");
    expect(found.outcome).toBe("needs_listing");
    expect(found.outcome === "needs_listing" && found.reason).toMatch(/isn't among the last cards shown \(1–5\)/);
  });

  it("asks when the search changed since its cards were shown", async () => {
    const deps = setup();
    deps.store.saveShown("chat", shown(1, ["A1", "A2", "A3", "A4", "A5"], SEARCH));
    deps.store.save("chat", { sources: {}, maxPrice: 900_000 });
    expect((await findTarget(deps, "chat", "7")).outcome).toBe("needs_listing");
  });

  it("asks when the number is past the search's last result", async () => {
    const deps = setup();
    deps.store.save("chat", SEARCH);
    deps.store.saveShown("chat", shown(1, ["A1", "A2", "A3", "A4", "A5"], SEARCH));
    const found = await findTarget(deps, "chat", "12");
    expect(found.outcome).toBe("needs_listing");
    expect(found.outcome === "needs_listing" && found.reason).toMatch(/past the last result.*Ask which listing they mean.*Do not call show_listings/);
  });

  it("asks when the number isn't among the last cards and there is no saved search", async () => {
    const deps = setup();
    deps.store.saveShown("chat", shown(1, ["A1", "A2"]));
    const found = await findTarget(deps, "chat", "4");
    expect(found.outcome === "needs_listing" && found.reason).toMatch(/isn't among the last cards shown \(1–2\).*Do not call show_listings/);
  });

  it("says a listing shown earlier is no longer for sale when it has left the table", async () => {
    const deps = setup();
    deps.store.saveShown("chat", shown(1, ["A1", "GONE"]));
    const found = await findTarget(deps, "chat", "2");
    expect(found.outcome).toBe("not_found");
    expect(found.outcome === "not_found" && found.reason).toMatch(/no longer for sale/);
  });

  it("returns one target when the listing is stored twice", async () => {
    const deps = setup();
    deps.store.saveShown("chat", shown(1, ["A1"]));
    expect(await findTarget(deps, "chat", " 1 ")).toMatchObject({ outcome: "ok", target: { L_ListingID: "A1" } });
  });
});

describe("findTarget by MLS number", () => {
  it.each(["MLS# 100000002", "mls 100000002", "100000002", "MLS#100000002", "MLS `100000002`", "`100000002`"])("%s", async (ref) => {
    expect(await findTarget(setup(), "chat", ref)).toMatchObject({ outcome: "ok", target: { L_ListingID: "A2" } });
  });

  it("is not_found for an MLS number not in the table", async () => {
    expect((await findTarget(setup(), "chat", "999999999")).outcome).toBe("not_found");
  });
});

describe("findTarget by address", () => {
  it("finds a listing by street and city, in any case", async () => {
    expect(await findTarget(setup(), "chat", "12 example ln, sampleton")).toMatchObject({ outcome: "ok", target: { L_ListingID: "A1" } });
  });

  it("uses the city after the comma to tell two streets apart", async () => {
    expect(await findTarget(setup(), "chat", "40 Oak St, Otherville")).toMatchObject({ outcome: "ok", target: { L_ListingID: "A3" } });
  });

  it("asks which one when a street matches 2 listings", async () => {
    const found = await findTarget(setup(), "chat", "40 Oak St");
    expect(found.outcome).toBe("ambiguous");
    expect(found.outcome === "ambiguous" && found.candidates).toEqual([
      { address: "40 Oak St", city: "Sampleton", mls: "100000002" },
      { address: "40 Oak St", city: "Otherville", mls: "100000003" },
    ]);
  });

  it("offers at most 3 when more match", async () => {
    const found = await findTarget(setup(), "chat", "7 Elm Ave");
    expect(found.outcome === "ambiguous" && found.candidates).toHaveLength(3);
  });

  it.each(["12 Example Ln, Sampleton 90000", "12 Example Ln, Sampleton, CA 90000", "12 Example Ln, Sampleton CA", "12 Example Ln, Sampleton, California 90000-1234"])(
    "finds a listing when the address carries a ZIP or state, as cards print it: %s",
    async (ref) => {
      expect(await findTarget(setup(), "chat", ref)).toMatchObject({ outcome: "ok", target: { L_ListingID: "A1" } });
    },
  );

  it.each(["5 Coast Hwy, Sampleca", "5 Coast Hwy, Sampleca, CA 90000"])("keeps a city name that ends in \"ca\": %s", async (ref) => {
    expect(await findTarget(setup(), "chat", ref)).toMatchObject({ outcome: "ok", target: { L_ListingID: "A9" } });
  });

  it("finds a listing under another spelling of its city", async () => {
    expect(await findTarget(setup(), "chat", "3 Desert Rd, Twentynine Palms")).toMatchObject({ outcome: "ok", target: { L_ListingID: "A8" } });
  });

  it("treats % and _ in the input as plain text", async () => {
    expect((await findTarget(setup(), "chat", "%")).outcome).toBe("not_found");
  });

  it("is not_found when no address matches", async () => {
    expect((await findTarget(setup(), "chat", "1 Nowhere Rd")).outcome).toBe("not_found");
  });
});

describe("findTarget without a usable reference", () => {
  it.each([[""], ["   "], [null], [undefined], [5], [{ listing: "2" }]])("%j → needs_listing", async (ref) => {
    expect((await findTarget(setup(), "chat", ref)).outcome).toBe("needs_listing");
  });
});
