import { describe, expect, it } from "vitest";
import {
  DESCRIPTION_CEIL,
  DESCRIPTION_FLOOR,
  PRICE_CAP_PCT,
  descriptionPoints,
  pricePoints,
  scoreCandidate,
  similarBecause,
  sizePoints,
  withinPriceCap,
  type Facts,
} from "../src/index.ts";

// Made-up homes.
const target: Facts = { price: 1_000_000, beds: 3, sqft: 1500, city: "Sampleton" };

describe("pricePoints (percent of the target's price)", () => {
  it.each([
    [1_040_000, 20],
    [960_000, 20],
    [1_040_001, 12],
    [880_000, 12],
    [1_120_000, 12],
    [1_250_000, 5],
    [750_000, 5],
    [1_250_001, 0],
  ])("$1,000,000 vs %i → %i", (other, points) => {
    expect(pricePoints(1_000_000, other)).toBe(points);
  });

  it("gives 0 when either price is missing or not positive", () => {
    expect(pricePoints(null, 1_000_000)).toBe(0);
    expect(pricePoints(1_000_000, null)).toBe(0);
    expect(pricePoints(0, 0)).toBe(0);
  });
});

describe("sizePoints (square feet)", () => {
  it.each([
    [1800, 10],
    [1200, 10],
    [1801, 5],
    [2200, 5],
    [2201, 0],
  ])("1,500 vs %i → %i", (other, points) => {
    expect(sizePoints(1500, other)).toBe(points);
  });

  it("gives 0 when either size is missing", () => {
    expect(sizePoints(null, 1500)).toBe(0);
    expect(sizePoints(1500, 0)).toBe(0);
  });
});

describe("descriptionPoints", () => {
  it("spreads 0.80–0.95 over 0–40 points", () => {
    expect(DESCRIPTION_FLOOR).toBe(0.8);
    expect(DESCRIPTION_CEIL).toBe(0.95);
    expect(descriptionPoints(0.8)).toBe(0);
    expect(descriptionPoints(0.875)).toBe(20);
    expect(descriptionPoints(0.95)).toBe(40);
  });

  it("stays within 0–40, and is 0 without a vector", () => {
    expect(descriptionPoints(0.99)).toBe(40);
    expect(descriptionPoints(0.5)).toBe(0);
    expect(descriptionPoints(null)).toBe(0);
  });

  it("keeps one decimal", () => {
    expect(descriptionPoints(0.9)).toBe(26.7);
  });
});

describe("scoreCandidate", () => {
  it("gives a full match 100 points, rule by rule", () => {
    expect(scoreCandidate(target, { ...target }, 0.95)).toEqual({ price: 20, beds: 15, city: 15, sqft: 10, description: 40, total: 100 });
  });

  it("compares cities without case or surrounding spaces", () => {
    expect(scoreCandidate(target, { ...target, city: " sampleton " }, null).city).toBe(15);
    expect(scoreCandidate(target, { ...target, city: "Otherville" }, null).city).toBe(0);
  });

  it("gives beds points only for the same number of bedrooms", () => {
    expect(scoreCandidate(target, { ...target, beds: 4 }, null).beds).toBe(0);
    expect(scoreCandidate(target, { ...target, beds: null }, null).beds).toBe(0);
    expect(scoreCandidate({ ...target, beds: null }, { ...target, beds: null }, null).beds).toBe(0);
  });

  it("gives nothing for missing facts, never an error", () => {
    const blank: Facts = { price: null, beds: null, sqft: null, city: null };
    expect(scoreCandidate(blank, blank, null)).toEqual({ price: 0, beds: 0, city: 0, sqft: 0, description: 0, total: 0 });
  });

  it("totals the rules", () => {
    const points = scoreCandidate(target, { price: 1_100_000, beds: 3, sqft: 2000, city: "Otherville" }, 0.875);
    expect(points).toEqual({ price: 12, beds: 15, city: 0, sqft: 5, description: 20, total: 52 });
  });
});

describe("similarBecause", () => {
  it("lists every rule that scored, in plain words", () => {
    const points = scoreCandidate(target, { ...target }, 0.9);
    expect(similarBecause(target, { ...target }, points)).toEqual([
      "same city",
      "3 beds",
      "price within 4%",
      "size within 300 sq ft",
      "similar description",
    ]);
  });

  it("names the wider steps, and says 1 bed", () => {
    const one = { ...target, beds: 1 };
    const other: Facts = { price: 1_200_000, beds: 1, sqft: 2100, city: "Otherville" };
    expect(similarBecause(one, other, scoreCandidate(one, other, null))).toEqual(["1 bed", "price within 25%", "size within 700 sq ft"]);
  });

  it("mentions the description only at 20 points or more", () => {
    const other: Facts = { price: null, beds: null, sqft: null, city: null };
    expect(similarBecause(target, other, scoreCandidate(target, other, 0.874))).toEqual([]);
    expect(similarBecause(target, other, scoreCandidate(target, other, 0.875))).toEqual(["similar description"]);
  });
});

describe("withinPriceCap (30% of the target's price)", () => {
  it.each([
    [1_300_000, true],
    [1_300_001, false],
    [700_000, true],
    [699_999, false],
  ])("1,000,000 vs %i → %s", (other, within) => {
    expect(PRICE_CAP_PCT).toBe(30);
    expect(withinPriceCap(1_000_000, other)).toBe(within);
  });

  it("puts no cap on a missing price", () => {
    expect(withinPriceCap(null, 2_000_000)).toBe(true);
    expect(withinPriceCap(1_000_000, null)).toBe(true);
  });
});

describe("location points in a big city need the same ZIP", () => {
  const big: Facts = { ...target, city: "Bigtown", zip: "90045", bigCity: true };

  it("gives a big city's same-ZIP home the 15 points, as \"same ZIP\"", () => {
    const other: Facts = { ...big, bigCity: undefined, zip: "90045-1234" };
    const points = scoreCandidate(big, other, null);
    expect(points.city).toBe(15);
    expect(similarBecause(big, other, points)).toContain("same ZIP");
    expect(similarBecause(big, other, points)).not.toContain("same city");
  });

  it("gives nothing for another ZIP of a big city, or a missing ZIP", () => {
    expect(scoreCandidate(big, { ...big, zip: "90016" }, null).city).toBe(0);
    expect(scoreCandidate(big, { ...big, zip: null }, null).city).toBe(0);
    expect(scoreCandidate({ ...big, zip: null }, { ...big, zip: null }, null).city).toBe(0);
  });

  it("keeps same city elsewhere, whatever the ZIP", () => {
    const small: Facts = { ...target, zip: "90000", bigCity: false };
    const points = scoreCandidate(small, { ...small, zip: "90001" }, null);
    expect(points.city).toBe(15);
    expect(similarBecause(small, { ...small, zip: "90001" }, points)).toContain("same city");
  });
});
