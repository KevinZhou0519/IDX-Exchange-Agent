// The price check's advantages and disadvantages: how a listing compares with
// the same similar sold homes its price was checked against, on a fixed list
// of recorded features (pool, view, age, lot size, HOA) with fixed thresholds.
// Only measured facts, each with its numbers; the seller's description is
// never used, and nothing about schools, neighbors or who lives nearby.
import { median } from "./median.ts";

type Num = number | string | null;

/** What a sold home records about the compared features. */
export type SaleFeatures = {
  PoolPrivateYN: string | null;
  ViewYN: string | null;
  YearBuilt: Num;
  LotSizeSquareFeet: Num;
  AssociationFee: Num;
};

/** The listing's features; null when its record doesn't say. */
export type HomeFeatures = { pool: boolean | null; view: boolean | null; year: number | null; lot: number | null; hoa: number | null };

export type FeatureComparison = { advantages: string[]; disadvantages: string[] };

/** A feature is compared only when at least this many sold homes record it. */
export const MIN_FEATURE_SALES = 5;
/** Built this many years apart from the typical year counts as newer or older. */
export const YEARS_APART = 10;
/** A lot this share bigger or smaller than the typical lot counts. */
export const LOT_SHARE = 0.2;
/** An HOA this many dollars a month apart from the typical fee counts. */
export const HOA_APART = 100;

const number = (value: Num): number | null => {
  if (value === null || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
};
/** "1" yes, "" or "0" no, null unknown: the data's spelling. */
const yesNo = (value: string | null | undefined): boolean | null => (value == null ? null : value === "1");
const dollars = (n: number) => `$${Math.round(n).toLocaleString("en-US")}`;
const sqft = (n: number) => `${Math.round(n).toLocaleString("en-US")} sq ft`;
const howMany = (n: number, of: number) => `${n === 0 ? "none" : n} of the ${of}`;

/** The listing's features, read from its row the way cards read them. */
export function homeFeatures(row: { PoolPrivateYN: string | null; ViewYN: string | null; YearBuilt: Num; LotSizeSquareFeet?: Num; AssociationFee: Num }): HomeFeatures {
  const year = number(row.YearBuilt);
  const lot = number(row.LotSizeSquareFeet ?? null);
  return { pool: yesNo(row.PoolPrivateYN), view: yesNo(row.ViewYN), year: year && year > 0 ? year : null, lot: lot && lot > 0 ? lot : null, hoa: number(row.AssociationFee) };
}

export function compareFeatures(home: HomeFeatures, sales: SaleFeatures[]): FeatureComparison {
  const advantages: string[] = [];
  const disadvantages: string[] = [];

  const yesNoFeature = (has: boolean | null, values: (string | null)[], plus: string, minus: string) => {
    const known = values.map(yesNo).filter((v): v is boolean => v !== null);
    if (has === null || known.length < MIN_FEATURE_SALES) return;
    const withIt = known.filter(Boolean).length;
    if (has && withIt < known.length / 2) advantages.push(`${plus}: ${howMany(withIt, known.length)} had one`);
    if (!has && withIt > known.length / 2) disadvantages.push(`${minus}: ${howMany(withIt, known.length)} had one`);
  };
  yesNoFeature(home.pool, sales.map((s) => s.PoolPrivateYN), "Private pool", "No private pool");
  yesNoFeature(home.view, sales.map((s) => s.ViewYN), "View", "No view");

  const years = sales.map((s) => number(s.YearBuilt)).filter((n): n is number => n !== null && n > 0);
  if (home.year !== null && years.length >= MIN_FEATURE_SALES) {
    const typical = Math.round(median(years)!);
    if (home.year - typical >= YEARS_APART) advantages.push(`Newer: built ${home.year}; typical was ${typical}`);
    if (typical - home.year >= YEARS_APART) disadvantages.push(`Older: built ${home.year}; typical was ${typical}`);
  }

  const lots = sales.map((s) => number(s.LotSizeSquareFeet)).filter((n): n is number => n !== null && n > 0);
  if (home.lot !== null && lots.length >= MIN_FEATURE_SALES) {
    const typical = median(lots)!;
    const about = `typical was about ${sqft(Math.round(typical / 100) * 100)}`;
    if (home.lot >= typical * (1 + LOT_SHARE)) advantages.push(`Bigger lot: ${sqft(home.lot)}; ${about}`);
    if (home.lot <= typical * (1 - LOT_SHARE)) disadvantages.push(`Smaller lot: ${sqft(home.lot)}; ${about}`);
  }

  const fees = sales.map((s) => number(s.AssociationFee)).filter((n): n is number => n !== null && n >= 0);
  if (home.hoa !== null && fees.length >= MIN_FEATURE_SALES) {
    const paying = fees.filter((f) => f > 0);
    const most = paying.length > fees.length / 2;
    if (home.hoa === 0) {
      if (most) advantages.push(`No HOA: ${howMany(paying.length, fees.length)} pay one`);
    } else if (!most) {
      disadvantages.push(`HOA ${dollars(home.hoa)}/mo: ${howMany(paying.length, fees.length)} pay one`);
    } else {
      const typical = median(paying)!;
      if (typical - home.hoa >= HOA_APART) advantages.push(`Lower HOA: ${dollars(home.hoa)}/mo; typical was ${dollars(typical)}/mo`);
      if (home.hoa - typical >= HOA_APART) disadvantages.push(`Higher HOA: ${dollars(home.hoa)}/mo; typical was ${dollars(typical)}/mo`);
    }
  }
  return { advantages, disadvantages };
}

/** The comparison as text; a section with nothing in it is left out. */
export function featureSections(c: FeatureComparison, sales: number): string {
  const bullets = (lines: string[]) => lines.map((line) => `• ${line}`).join("\n");
  const against = `compared with those ${sales} homes:`;
  const parts: string[] = [];
  if (c.advantages.length) parts.push(`Advantages, ${against}\n${bullets(c.advantages)}`);
  if (c.disadvantages.length) parts.push(`Disadvantages${parts.length ? ":" : `, ${against}`}\n${bullets(c.disadvantages)}`);
  return parts.join("\n\n");
}
