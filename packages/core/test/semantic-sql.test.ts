import { describe, expect, it } from "vitest";
import { candidateIds, keywordRanking, listingsByIds, type ResolvedFilters } from "../src/index.ts";

const irvine: ResolvedFilters = {
  cities: [{ values: ["Irvine"], input: "Irvine", match: "exact", activeListings: 100 }],
  maxPrice: 1_000_000,
  sources: {},
};

describe("candidateIds", () => {
  it("is null when nothing narrows the search, so every listing is a candidate", () => {
    expect(candidateIds({ sources: {} })).toBeNull();
    expect(candidateIds({ wishes: "craftsman", sources: {} })).toBeNull();
  });

  it("selects the IDs that pass the filters", () => {
    expect(candidateIds(irvine)).toEqual({
      sql: "SELECT L_ListingID AS listing_id FROM rets_property WHERE L_City IN (?) AND L_SystemPrice <= ?",
      params: ["Irvine", 1_000_000],
    });
  });
});

describe("keywordRanking", () => {
  it("ranks by the FULLTEXT index within the filters, the text always a parameter", () => {
    const q = keywordRanking(irvine, "craftsman views", 50);
    expect(q.sql).toBe(
      "SELECT L_ListingID AS listing_id, MATCH(L_Remarks) AGAINST (? IN NATURAL LANGUAGE MODE) AS score " +
        "FROM rets_property WHERE L_City IN (?) AND L_SystemPrice <= ? " +
        "AND MATCH(L_Remarks) AGAINST (? IN NATURAL LANGUAGE MODE) ORDER BY score DESC, id ASC LIMIT ?",
    );
    expect(q.params).toEqual(["craftsman views", "Irvine", 1_000_000, "craftsman views", 50]);
  });

  it("works with no filters", () => {
    expect(keywordRanking({ sources: {} }, "x", 5).sql).toContain("WHERE 1=1 AND MATCH");
  });
});

describe("listingsByIds", () => {
  it("fetches card columns plus the listing ID", () => {
    const q = listingsByIds(["A", "B"]);
    expect(q.sql).toMatch(/^SELECT L_Address, .*L_Remarks, L_ListingID FROM rets_property WHERE L_ListingID IN \(\?, \?\) ORDER BY id$/);
    expect(q.params).toEqual(["A", "B"]);
  });

  it("refuses an empty list rather than build broken SQL", () => {
    expect(() => listingsByIds([])).toThrow();
  });
});
