import { describe, expect, it } from "vitest";
import { compareFeatures, featureSections, type SaleFeatures } from "../src/index.ts";

// Made-up sold homes.
const sale = (over: Partial<SaleFeatures> = {}): SaleFeatures => ({
  PoolPrivateYN: "",
  ViewYN: "",
  YearBuilt: 1980,
  LotSizeSquareFeet: 5000,
  AssociationFee: 150,
  ...over,
});
const twelve = (over: Partial<SaleFeatures> = {}) => Array.from({ length: 12 }, () => sale(over));
const home = { pool: false, view: false, year: 1980, lot: 5000, hoa: 150 };

describe("compareFeatures", () => {
  it("finds nothing when the home is like the sold homes", () => {
    expect(compareFeatures(home, twelve())).toEqual({ advantages: [], disadvantages: [] });
  });

  it("counts a pool or view as a plus when fewer than half the sold homes had one", () => {
    const sales = [...twelve().slice(0, 9), ...twelve({ PoolPrivateYN: "1", ViewYN: "1" }).slice(0, 3)];
    expect(compareFeatures({ ...home, pool: true, view: true }, sales).advantages).toEqual([
      "Private pool: 3 of the 12 had one",
      "View: 3 of the 12 had one",
    ]);
    expect(compareFeatures({ ...home, pool: true }, twelve()).advantages).toEqual(["Private pool: none of the 12 had one"]);
  });

  it("counts a missing pool or view as a minus only when most sold homes had one", () => {
    const sales = [...twelve({ PoolPrivateYN: "1", ViewYN: "1" }).slice(0, 7), ...twelve().slice(0, 5)];
    expect(compareFeatures(home, sales).disadvantages).toEqual(["No private pool: 7 of the 12 had one", "No view: 7 of the 12 had one"]);
    expect(compareFeatures(home, twelve({ ViewYN: "1" }).slice(0, 6).concat(twelve().slice(0, 6))).disadvantages).toEqual([]);
  });

  it("compares age by 10 years or more against the typical year", () => {
    expect(compareFeatures({ ...home, year: 2005 }, twelve()).advantages).toEqual(["Newer: built 2005; typical was 1980"]);
    expect(compareFeatures({ ...home, year: 1965 }, twelve()).disadvantages).toEqual(["Older: built 1965; typical was 1980"]);
    expect(compareFeatures({ ...home, year: 1989 }, twelve())).toEqual({ advantages: [], disadvantages: [] });
  });

  it("compares lot size by 20% or more, rounding the typical lot", () => {
    expect(compareFeatures({ ...home, lot: 8125 }, twelve({ LotSizeSquareFeet: 4437 })).advantages).toEqual([
      "Bigger lot: 8,125 sq ft; typical was about 4,400 sq ft",
    ]);
    expect(compareFeatures({ ...home, lot: 3000 }, twelve()).disadvantages).toEqual(["Smaller lot: 3,000 sq ft; typical was about 5,000 sq ft"]);
  });

  it("compares the HOA by $100 a month or more, and no HOA against most paying one", () => {
    expect(compareFeatures({ ...home, hoa: 399 }, twelve({ AssociationFee: 190 })).disadvantages).toEqual(["Higher HOA: $399/mo; typical was $190/mo"]);
    expect(compareFeatures({ ...home, hoa: 40 }, twelve({ AssociationFee: 190 })).advantages).toEqual(["Lower HOA: $40/mo; typical was $190/mo"]);
    const someZero = [...twelve().slice(0, 7), ...twelve({ AssociationFee: 0 }).slice(0, 5)];
    expect(compareFeatures({ ...home, hoa: 0 }, someZero).advantages).toEqual(["No HOA: 7 of the 12 pay one"]);
    expect(compareFeatures({ ...home, hoa: 300 }, twelve({ AssociationFee: 0 })).disadvantages).toEqual(["HOA $300/mo: none of the 12 pay one"]);
  });

  it("skips what the home or too few sold homes don't record", () => {
    const unknown = { pool: null, view: null, year: null, lot: null, hoa: null };
    expect(compareFeatures(unknown, twelve({ PoolPrivateYN: "1" }))).toEqual({ advantages: [], disadvantages: [] });
    const sparse = [...twelve({ LotSizeSquareFeet: null, PoolPrivateYN: null }).slice(0, 8), ...twelve({ LotSizeSquareFeet: 1000 }).slice(0, 4)];
    expect(compareFeatures({ ...home, pool: true, lot: 9000 }, sparse)).toEqual({ advantages: [], disadvantages: [] });
  });
});

describe("featureSections", () => {
  it("writes only the sections that have something", () => {
    expect(featureSections({ advantages: ["Private pool: none of the 12 had one"], disadvantages: [] }, 12)).toBe(
      "Advantages, compared with those 12 homes:\n• Private pool: none of the 12 had one",
    );
    expect(featureSections({ advantages: [], disadvantages: ["Higher HOA: $399/mo; typical was $190/mo"] }, 18)).toBe(
      "Disadvantages, compared with those 18 homes:\n• Higher HOA: $399/mo; typical was $190/mo",
    );
    expect(featureSections({ advantages: ["a"], disadvantages: ["b"] }, 12)).toBe("Advantages, compared with those 12 homes:\n• a\n\nDisadvantages:\n• b");
    expect(featureSections({ advantages: [], disadvantages: [] }, 12)).toBe("");
  });
});
