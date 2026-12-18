// "Is it priced fairly?": a listing's asking price per sq ft against the median
// of similar sold homes (the caller picks them: within 1–3 miles, else the
// whole city). Market data, not an appraisal.
import { FLAT_PCT } from "./market.ts";
import { median } from "./median.ts";
import type { FeatureComparison } from "./price-features.ts";

/** Fewer similar sales than this is too few to compare against. */
export const MIN_PRICE_CHECK_SALES = 5;
/** Sold homes within this share of the listing's size count as similar. */
export const SIZE_BAND = 0.2;

export type PriceCheck =
  | {
      outcome: "ok";
      sales: number;
      askingPerSqft: number;
      medianPerSqft: number;
      /** Whole percent, + above / − below the median. */
      diffPct: number;
      direction: "above" | "below" | "about";
      /** The sold data's date range (YYYY-MM-DD). */
      from: string;
      to: string;
      area?: PriceCheckArea;
      /** How its recorded features compare with the same sold homes. */
      features?: FeatureComparison;
    }
  | { outcome: "too_few"; sales: number; area?: PriceCheckArea }
  | { outcome: "missing"; field: "size" | "price" | "type" | "city" };

/** Where the sales came from: within `miles` of the listing, or (no `miles`) the whole city. */
export type PriceCheckArea = { miles?: number; city: string };

type SaleSize = { ClosePrice: number | string | null; LivingArea: number | string | null };

const positive = (n: number | string | null): number | null => {
  const value = n === null ? NaN : Number(n);
  return Number.isFinite(value) && value > 0 ? value : null;
};

/** The size range of sold homes to compare with, in whole square feet. */
export function sizeBand(sqft: number): [number, number] {
  return [Math.round(sqft * (1 - SIZE_BAND)), Math.round(sqft * (1 + SIZE_BAND))];
}

export function priceCheck(
  target: { price: number | null; sqft: number | null },
  sales: SaleSize[],
  window: { first: string; last: string },
): PriceCheck {
  const price = positive(target.price);
  if (price === null) return { outcome: "missing", field: "price" };
  const sqft = positive(target.sqft);
  if (sqft === null) return { outcome: "missing", field: "size" };
  const perSqft = sales.flatMap((s) => {
    const closed = positive(s.ClosePrice);
    const size = positive(s.LivingArea);
    return closed !== null && size !== null ? [closed / size] : [];
  });
  if (perSqft.length < MIN_PRICE_CHECK_SALES) return { outcome: "too_few", sales: perSqft.length };
  const typical = median(perSqft)!;
  const asking = price / sqft;
  const pct = ((asking - typical) / typical) * 100;
  return {
    outcome: "ok",
    sales: perSqft.length,
    askingPerSqft: Math.round(asking),
    medianPerSqft: Math.round(typical),
    diffPct: Math.round(pct),
    direction: Math.abs(pct) < FLAT_PCT ? "about" : pct > 0 ? "above" : "below",
    from: window.first,
    to: window.last,
  };
}
