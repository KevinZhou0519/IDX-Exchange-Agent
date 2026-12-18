import { describe, expect, it } from "vitest";
import { MIN_PRICE_CHECK_SALES, SIZE_BAND, priceCheck, similarSales, sizeBand } from "../src/index.ts";

// Made-up sales.
const window = { first: "2026-03-18", last: "2026-09-17" };
const sale = (perSqft: number, sqft = 1000) => ({ ClosePrice: perSqft * sqft, LivingArea: sqft });
const fiveAt500 = [sale(500), sale(490, 1100), sale(510, 900), sale(500, 1200), sale(505, 950)];

describe("priceCheck", () => {
  it("compares the asking price per sq ft with the median of similar sales", () => {
    expect(MIN_PRICE_CHECK_SALES).toBe(5);
    expect(priceCheck({ price: 530_000, sqft: 1000 }, fiveAt500, window)).toEqual({
      outcome: "ok",
      sales: 5,
      askingPerSqft: 530,
      medianPerSqft: 500,
      diffPct: 6,
      direction: "above",
      from: "2026-03-18",
      to: "2026-09-17",
    });
  });

  it("calls a difference under 2% about the same", () => {
    expect(priceCheck({ price: 509_000, sqft: 1000 }, fiveAt500, window)).toMatchObject({ direction: "about", diffPct: 2 });
  });

  it("says below with a negative difference", () => {
    expect(priceCheck({ price: 480_000, sqft: 1000 }, fiveAt500, window)).toMatchObject({ direction: "below", diffPct: -4 });
  });

  it("needs at least 5 usable sales", () => {
    expect(priceCheck({ price: 500_000, sqft: 1000 }, fiveAt500.slice(0, 4), window)).toEqual({ outcome: "too_few", sales: 4 });
  });

  it("skips sales without a price or a size before counting", () => {
    const rows = [...fiveAt500.slice(0, 4), { ClosePrice: null, LivingArea: 1000 }, { ClosePrice: 500_000, LivingArea: 0 }];
    expect(priceCheck({ price: 500_000, sqft: 1000 }, rows, window)).toEqual({ outcome: "too_few", sales: 4 });
  });

  it("can't compare a home without a size or a price", () => {
    expect(priceCheck({ price: 500_000, sqft: null }, fiveAt500, window)).toEqual({ outcome: "missing", field: "size" });
    expect(priceCheck({ price: null, sqft: 1000 }, fiveAt500, window)).toEqual({ outcome: "missing", field: "price" });
  });
});

describe("sizeBand", () => {
  it("is ±20% of the home's size, in whole square feet", () => {
    expect(SIZE_BAND).toBe(0.2);
    expect(sizeBand(1500)).toEqual([1200, 1800]);
    expect(sizeBand(1234)).toEqual([987, 1481]);
  });
});

describe("similarSales", () => {
  it("selects only the price, size and date of sales of that type, in those city spellings and size band, up to today", () => {
    const q = similarSales(["29 Palms", "Twentynine Palms"], "SingleFamilyResidence", 1200, 1800);
    expect(q.sql).toBe(
      "SELECT ClosePrice, LivingArea, CloseDate, PoolPrivateYN, ViewYN, YearBuilt, LotSizeSquareFeet, AssociationFee FROM california_sold WHERE City IN (?, ?) AND PropertySubType = ? " +
        "AND LivingArea BETWEEN ? AND ? AND ClosePrice > 0 AND CloseDate <= CURDATE()",
    );
    expect(q.params).toEqual(["29 Palms", "Twentynine Palms", "SingleFamilyResidence", 1200, 1800]);
  });
});
