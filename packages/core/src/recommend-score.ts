// The handbook's similarity score, out of 100: 60 points for the facts
// (price, beds, city, size) and 40 for how alike the descriptions are.
// Pure functions: the listings come in, the points go out.

export type Facts = {
  price: number | null;
  beds: number | null;
  sqft: number | null;
  city: string | null;
  zip?: string | null;
  /** Set on the target: its city is big enough that the same place means the same ZIP. */
  bigCity?: boolean;
};

export type Points = { price: number; beds: number; city: number; sqft: number; description: number; total: number };

/** Price steps as a share of the target's price (the handbook's $50K/$150K/$300K at a $1.2M home). */
const PRICE_STEPS: [percent: number, points: number][] = [
  [4, 20],
  [12, 12],
  [25, 5],
];
/** Size steps in square feet (handbook). */
const SIZE_STEPS: [sqft: number, points: number][] = [
  [300, 10],
  [700, 5],
];
const BEDS_POINTS = 15;
const CITY_POINTS = 15;
const DESCRIPTION_POINTS = 40;

/**
 * Listing-to-listing similarity is bunched: on 200 real targets the nearest
 * other listing scored a median 0.93 and the 2,000th 0.80. So 0.80 counts as
 * 0 description points and 0.95 (a near-identical description) as 40.
 */
export const DESCRIPTION_FLOOR = 0.8;
export const DESCRIPTION_CEIL = 0.95;
/** Description points from which "similar description" is given as a reason. */
const SIMILAR_DESCRIPTION = 20;

const known = (n: number | null): n is number => n !== null && Number.isFinite(n) && n > 0;
const oneDecimal = (n: number) => Math.round(n * 10) / 10;
const sameCity = (a: string | null, b: string | null) => !!a?.trim() && a.trim().toLowerCase() === b?.trim().toLowerCase();
const zip5 = (zip: string | null | undefined) => (zip ?? "").trim().slice(0, 5);
const sameZip = (a: string | null | undefined, b: string | null | undefined) => /^\d{5}$/.test(zip5(a)) && zip5(a) === zip5(b);
/** Same city; in a big city (Los Angeles spans very different areas) also the same ZIP. */
const samePlace = (target: Facts, other: Facts) => sameCity(target.city, other.city) && (!target.bigCity || sameZip(target.zip, other.zip));

function step<T extends number>(steps: [T, number][], fits: (limit: T) => boolean): number {
  return steps.find(([limit]) => fits(limit))?.[1] ?? 0;
}

export function pricePoints(target: number | null, other: number | null): number {
  if (!known(target) || !known(other)) return 0;
  // Compared as 100 × difference ≤ percent × price, so 4% of $1M is exactly $40,000.
  return step(PRICE_STEPS, (percent) => Math.abs(other - target) * 100 <= percent * target);
}

/**
 * Candidates further than this from the target's price come after every one
 * within it: on review, a luxury condo's list filled with condos at half its
 * price, which scored on beds, city and size alone.
 */
export const PRICE_CAP_PCT = 30;

/** True when `other` is within PRICE_CAP_PCT of the target's price, or either price is missing. */
export function withinPriceCap(target: number | null, other: number | null): boolean {
  if (!known(target) || !known(other)) return true;
  return Math.abs(other - target) * 100 <= PRICE_CAP_PCT * target;
}

export function sizePoints(target: number | null, other: number | null): number {
  if (!known(target) || !known(other)) return 0;
  return step(SIZE_STEPS, (sqft) => Math.abs(other - target) <= sqft);
}

export function descriptionPoints(cosine: number | null): number {
  if (cosine === null || !Number.isFinite(cosine)) return 0;
  const share = (cosine - DESCRIPTION_FLOOR) / (DESCRIPTION_CEIL - DESCRIPTION_FLOOR);
  return oneDecimal(DESCRIPTION_POINTS * Math.min(1, Math.max(0, share)));
}

export function scoreCandidate(target: Facts, other: Facts, cosine: number | null): Points {
  const price = pricePoints(target.price, other.price);
  const beds = known(target.beds) && target.beds === other.beds ? BEDS_POINTS : 0;
  const city = samePlace(target, other) ? CITY_POINTS : 0;
  const sqft = sizePoints(target.sqft, other.sqft);
  const description = descriptionPoints(cosine);
  return { price, beds, city, sqft, description, total: oneDecimal(price + beds + city + sqft + description) };
}

/** The rules that scored, in plain words, for the "Similar because" line. */
export function similarBecause(target: Facts, other: Facts, points: Points): string[] {
  const reasons: string[] = [];
  if (points.city) reasons.push(target.bigCity ? "same ZIP" : "same city");
  if (points.beds) reasons.push(`${other.beds} ${other.beds === 1 ? "bed" : "beds"}`);
  const priceStep = PRICE_STEPS.find(([, p]) => p === points.price);
  if (points.price && priceStep) reasons.push(`price within ${priceStep[0]}%`);
  const sizeStep = SIZE_STEPS.find(([, p]) => p === points.sqft);
  if (points.sqft && sizeStep) reasons.push(`size within ${sizeStep[0]} sq ft`);
  if (points.description >= SIMILAR_DESCRIPTION) reasons.push("similar description");
  return reasons;
}
