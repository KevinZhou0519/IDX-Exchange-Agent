// "More like this one": finds the listing the user means, then the most
// similar active listings by the handbook's score, and a price check against
// similar sold homes. recommend() is the service behind the mls_recommend tool.
import { CARD_INDENT, KEEP_CARDS, formatCard, type ListingRow } from "./cards.ts";
import { stripContacts } from "./embedding-text.ts";
import { dateName, windowOf } from "./market.ts";
import { matchCity } from "./match.ts";
import { priceCheck, sizeBand, type PriceCheck } from "./price-check.ts";
import { compareFeatures, featureSections, homeFeatures, type SaleFeatures } from "./price-features.ts";
import { vectorOf, type VectorIndex } from "./rank.ts";
import { scoreCandidate, similarBecause, withinPriceCap, type Facts, type Points } from "./recommend-score.ts";
import { similarRemarks } from "./relevance.ts";
import { searchKey, type SearchDeps } from "./search.ts";
import { declineFirst } from "./semantic.ts";
import type { ShownListing } from "./store.ts";
import type { SensitiveTopic } from "./wishes-text.ts";
import { PAGE_SIZE, listingsByIds, listingsPage, recommendCandidates, similarSales, similarSalesNear, targetByAddress, targetById, targetByMls } from "./sql.ts";

export type TargetRow = ListingRow & {
  L_ListingID: string;
  L_Type_: string | null;
  LMD_MP_Latitude?: number | string | null;
  LMD_MP_Longitude?: number | string | null;
  LotSizeSquareFeet?: number | string | null;
};

export type TargetCandidate = { address: string; city: string; mls: string };

export type TargetLookup =
  | { outcome: "ok"; target: TargetRow }
  | { outcome: "needs_listing" | "not_found"; reason: string }
  | { outcome: "ambiguous"; candidates: TargetCandidate[] };

/** Most listings offered when an address matches several. */
const MAX_CANDIDATES = 3;

const CARD_NUMBER = /^\d{1,2}$/;
// Cards print it in backticks (MLS `123456789`), so a copied number may keep them.
const MLS_NUMBER = /^(?:MLS\s*#?\s*)?`?(\d{6,})`?$/i;

const ASK = "Ask which listing they mean: its number on the last cards shown, its MLS number or its address.";
/** Without this the model fetched a page the user never saw and picked "card 2" from it. */
const WAIT = "Do not call show_listings or mls_recommend again until the user answers.";

/** One row per listing (a listing can be stored twice), in the order given. */
function distinct(rows: TargetRow[]): TargetRow[] {
  return [...new Map(rows.map((row) => [row.L_ListingID, row])).values()];
}

function shownRange(numbers: number[]): string {
  const sorted = [...numbers].sort((a, b) => a - b);
  return sorted.length === 1 ? `${sorted[0]}` : `${sorted[0]}–${sorted.at(-1)}`;
}

async function byCardNumber(deps: SearchDeps, sessionKey: string, n: number): Promise<TargetLookup> {
  const shown = deps.store.getShown(sessionKey);
  if (!shown.length) {
    return {
      outcome: "needs_listing",
      reason: `No listings have been shown in this chat yet, so card ${n} can't be found. ${ASK} You may offer to show the search results first. ${WAIT}`,
    };
  }
  const card = shown.find((c) => c.n === n);
  if (!card) return byResultNumber(deps, sessionKey, n, shown);
  const [target] = await deps.db.query<TargetRow>(targetById(card.listingId));
  return target
    ? { outcome: "ok", target }
    : { outcome: "not_found", reason: `Card ${n} is no longer for sale. Offer a new search.` };
}

/**
 * A number past the last cards shown ("the ninth one" after "Showing 1–5 of 9")
 * is that result of the saved search, in the order its cards are shown. A
 * number below them (after page 2, "the second one") could mean result 2 or the
 * second card on screen, so that, and anything without a saved search, is asked.
 */
async function byResultNumber(deps: SearchDeps, sessionKey: string, n: number, shown: ShownListing[]): Promise<TargetLookup> {
  const shownNumbers = shown.map((c) => c.n);
  const notShown = `Card ${n} isn't among the last cards shown (${shownRange(shownNumbers)}).`;
  const saved = deps.store.get(sessionKey);
  // Only cards the saved search itself listed (not recommendations, a description search, or an older search) continue into it.
  const listedBySaved = !!saved && shown.every((c) => c.search === searchKey(saved.filters));
  if (!listedBySaved || n < Math.max(...shownNumbers)) return { outcome: "needs_listing", reason: `${notShown} ${ASK} ${WAIT}` };
  const rows = await deps.db.query<ListingRow>(listingsPage(saved.filters, Math.ceil(n / PAGE_SIZE)));
  const id = rows[(n - 1) % PAGE_SIZE]?.L_ListingID;
  if (!id) return { outcome: "needs_listing", reason: `Card ${n} is past the last result of the search. ${ASK} ${WAIT}` };
  const [target] = await deps.db.query<TargetRow>(targetById(id));
  return target ? { outcome: "ok", target } : { outcome: "not_found", reason: `Result ${n} is no longer for sale. Offer a new search.` };
}

async function byAddress(deps: SearchDeps, text: string): Promise<TargetLookup> {
  const comma = text.indexOf(",");
  const street = (comma < 0 ? text : text.slice(0, comma)).trim();
  // Cards print "<street>, <City> <ZIP>"; people add ", CA" too. Only the city narrows the search.
  const city =
    comma < 0
      ? ""
      : text
          .slice(comma + 1)
          .replace(/[\s,]*\d{5}(?:-\d{4})?\s*$/, "") // a ZIP
          .replace(/[\s,]+(?:CA|California)\.?\s*$/i, "") // a state, after a space or comma
          .trim();
  if (!street) return { outcome: "needs_listing", reason: ASK };
  const rows = distinct(await deps.db.query<TargetRow>(targetByAddress(street, city ? cityNames(deps, city) : [], MAX_CANDIDATES + 1)));
  if (rows.length === 1) return { outcome: "ok", target: rows[0] };
  if (!rows.length) {
    return { outcome: "not_found", reason: `No home for sale matches the address "${text}". Ask them to check it, or offer a search.` };
  }
  return {
    outcome: "ambiguous",
    candidates: rows.slice(0, MAX_CANDIDATES).map((r) => ({ address: r.L_Address ?? "", city: r.L_City ?? "", mls: r.L_DisplayId ?? "" })),
  };
}

/**
 * The listing the user means by `ref`: a card number from the last cards shown
 * ("2"), an MLS number, or an address ("12 Example Ln, Sampleton").
 */
export async function findTarget(deps: SearchDeps, sessionKey: string, ref: unknown): Promise<TargetLookup> {
  const text = typeof ref === "string" ? ref.trim() : "";
  if (!text) return { outcome: "needs_listing", reason: ASK };
  if (CARD_NUMBER.test(text)) return byCardNumber(deps, sessionKey, Number(text));
  const mls = MLS_NUMBER.exec(text);
  if (mls) {
    const [target] = distinct(await deps.db.query<TargetRow>(targetByMls(mls[1])));
    return target
      ? { outcome: "ok", target }
      : { outcome: "not_found", reason: `No home for sale has MLS# ${mls[1]}. It may have sold; offer a search.` };
  }
  return byAddress(deps, text);
}

const ORDINALS = [
  "first", "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth", "ninth", "tenth",
  "eleventh", "twelfth", "thirteenth", "fourteenth", "fifteenth", "sixteenth", "seventeenth", "eighteenth", "nineteenth", "twentieth",
];
const ORDINAL = `(${ORDINALS.join("|")}|\\d{1,2}(?:st|nd|rd|th))`;
const CARD_WORDS = "one|home|house|listing|card|condo|townhouse|townhome|place|property";
const CARD_REFERENCES = [
  new RegExp(`\\b(?:the|that|this)\\s+${ORDINAL}\\b(?!-)`, "gi"),
  new RegExp(`\\b${ORDINAL}\\s+(?:${CARD_WORDS})\\b`, "gi"),
  /(?:\bnumber\s+|\bno\.\s*|#\s*|\bcard\s+|\blisting\s+)(\d{1,2})\b(?!\d)/gi,
];

/**
 * The one card number the user's message names ("the twelfth one", "the 3rd
 * home", "number 4"); null when it names none or several. The user's words beat
 * the number the model sends: told only 9 results exist, the model once swapped
 * "the twelfth one" for card 9.
 */
export function cardNumberInMessage(text: string): number | null {
  const found = new Set<number>();
  for (const pattern of CARD_REFERENCES) {
    for (const match of text.matchAll(pattern)) {
      const word = match[1].toLowerCase();
      const index = ORDINALS.indexOf(word);
      found.add(index >= 0 ? index + 1 : parseInt(word, 10));
    }
  }
  return found.size === 1 ? [...found][0] : null;
}

export const RECOMMEND_RESULTS = 5;
/** Best-scoring candidates read in full, so near-copies can be skipped and 5 still remain. */
const CARD_POOL = 15;
/** Description text kept with each match for the model to say what is alike. */
const MATCH_REMARKS_CHARS = 300;

export type RecommendDeps = SearchDeps & { vectors: () => VectorIndex | null };

export type RecommendMatch = { listingId: string; card: string; remarks: string; points: Points; because: string[] };

export type RecommendResult = {
  outcome: "ok" | "no_matches" | "needs_listing" | "not_found" | "ambiguous";
  instruction: string;
  target?: { listingId: string; address: string; city: string; mls: string };
  matches?: RecommendMatch[];
  text?: string;
  priceCheck?: PriceCheck;
  priceCheckText?: string;
  candidates?: TargetCandidate[];
  declinedPart?: SensitiveTopic;
  factsOnly?: boolean;
};

type CandidateRow = Pick<ListingRow, "L_Address" | "L_City" | "L_Zip" | "L_SystemPrice" | "L_Keyword2" | "LM_Int2_3"> & { L_ListingID: string };

/** Cities with at least this many listings span very different areas, so the same place means the same ZIP. */
export const BIG_CITY_LISTINGS = 1000;

/** Price check circles around the listing, widest last, and the sales one must hold to be used. */
const NEARBY_MILES = [1, 2, 3];
const NEARBY_MIN_SALES = 10;
const EARTH_RADIUS_MILES = 3958.8;

type NearbySale = SaleFeatures & { ClosePrice: number; LivingArea: number; Latitude: number | string; Longitude: number | string };
type Point = { lat: number; lon: number };

/** Straight-line distance in miles (haversine). */
export function milesBetween(a: Point, b: Point): number {
  const rad = (deg: number) => (deg * Math.PI) / 180;
  const h = Math.sin(rad(b.lat - a.lat) / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lon - a.lon) / 2) ** 2;
  return 2 * EARTH_RADIUS_MILES * Math.asin(Math.sqrt(h));
}

/** The listing's map point, or null when it has none or it lies outside California (a typo). */
function coordinatesOf(target: TargetRow): Point | null {
  const lat = numberOf(target.LMD_MP_Latitude ?? null);
  const lon = numberOf(target.LMD_MP_Longitude ?? null);
  if (lat === null || lon === null) return null;
  return lat >= 32 && lat <= 42.1 && lon >= -124.5 && lon <= -114 ? { lat, lon } : null;
}

const numberOf = (v: number | string | null | undefined): number | null => {
  const n = v === null || v === undefined || v === "" ? NaN : Number(v);
  return Number.isFinite(n) ? n : null;
};
const key = (s: string | null | undefined) => (s ?? "").trim().toLowerCase();
const dollars = (n: number) => `$${n.toLocaleString("en-US")}`;

function factsOf(row: CandidateRow): Facts {
  return { price: numberOf(row.L_SystemPrice), beds: numberOf(row.L_Keyword2), sqft: numberOf(row.LM_Int2_3), city: row.L_City, zip: row.L_Zip };
}

/** Every dataset spelling of the target's city ("29 Palms" and "Twentynine Palms"). */
function cityNames(deps: SearchDeps, city: string): string[] {
  const match = matchCity(city, deps.vocab);
  return "values" in match && (match.kind === "exact" || match.kind === "alias") ? match.values : [city];
}

function dot(a: Float32Array, b: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += a[i] * b[i];
  return sum;
}

function dateRange(first: string, last: string): string {
  const from = dateName(first);
  return first.slice(0, 4) === last.slice(0, 4) ? `${from.replace(/, \d{4}$/, "")} – ${dateName(last)}` : `${from} – ${dateName(last)}`;
}

const NOT_APPRAISAL = "This is market data, not an appraisal.";

/** "within 2 miles", or "in Sampleton" for the whole city. */
const placePhrase = (area: { miles?: number; city: string } | undefined, city: string) =>
  area?.miles ? `within ${area.miles} ${area.miles === 1 ? "mile" : "miles"}` : `in ${area?.city ?? city}`;

/** The price check in words, so the model quotes it instead of doing math. */
export function priceCheckSentence(check: PriceCheck, address: string, city: string): string {
  switch (check.outcome) {
    case "ok": {
      const compared =
        check.direction === "about"
          ? `about the same as the typical ${dollars(check.medianPerSqft)} per sq ft`
          : `about ${Math.abs(check.diffPct)}% ${check.direction} the typical ${dollars(check.medianPerSqft)} per sq ft`;
      const sentence =
        `Price check: ${address} is asking ${dollars(check.askingPerSqft)} per sq ft, ${compared} of ${check.sales} similar homes ` +
        `sold ${placePhrase(check.area, city)} (${dateRange(check.from, check.to)}).`;
      const sections = check.features ? featureSections(check.features, check.sales) : "";
      return sections ? `${sentence}\n\n${sections}\n\n${NOT_APPRAISAL}` : `${sentence} ${NOT_APPRAISAL}`;
    }
    case "too_few":
      return `Price check: only ${check.sales} similar ${check.sales === 1 ? "home has" : "homes have"} sold ${placePhrase(check.area, city)} in the data, too few to compare its price with.`;
    case "missing":
      return `Price check: not available, because the listing has no ${check.field === "type" ? "home type" : check.field} listed.`;
  }
}

async function checkPrice(deps: RecommendDeps, target: TargetRow, names: string[]): Promise<PriceCheck> {
  const price = numberOf(target.L_SystemPrice);
  const sqft = numberOf(target.LM_Int2_3);
  if (!price || price <= 0) return { outcome: "missing", field: "price" };
  if (!sqft || sqft <= 0) return { outcome: "missing", field: "size" };
  if (!target.L_Type_) return { outcome: "missing", field: "type" };
  if (!names.length) return { outcome: "missing", field: "city" };
  const [min, max] = sizeBand(sqft);
  const city = target.L_City?.trim() ?? names[0];
  const window = await windowOf(deps.db);
  // Nearby first: a big city's median mixes very different areas, and one ZIP can hold too few sales.
  const here = coordinatesOf(target);
  if (here) {
    const box = await deps.db.query<NearbySale>(similarSalesNear(here.lat, here.lon, NEARBY_MILES.at(-1)!, target.L_Type_, min, max));
    const away = box.map((sale) => ({ sale, miles: milesBetween(here, { lat: Number(sale.Latitude), lon: Number(sale.Longitude) }) }));
    for (const miles of NEARBY_MILES) {
      const near = away.filter((a) => a.miles <= miles).map((a) => a.sale);
      if (near.length < NEARBY_MIN_SALES) continue;
      const check = priceCheck({ price, sqft }, near, window);
      if (check.outcome === "ok") return { ...check, area: { miles, city }, features: compareFeatures(homeFeatures(target), near) };
    }
  }
  const inCity = await deps.db.query<SaleFeatures & { ClosePrice: number; LivingArea: number }>(similarSales(names, target.L_Type_, min, max));
  const check = priceCheck({ price, sqft }, inCity, window);
  if (check.outcome === "ok") return { ...check, area: { city }, features: compareFeatures(homeFeatures(target), inCity) };
  return check.outcome === "missing" ? check : { ...check, area: { city } };
}

/** The best-scoring candidates, best first: within the price cap, then total points, description points, ID. */
function rank(deps: RecommendDeps, target: TargetRow, rows: CandidateRow[], names: string[]) {
  const index = deps.vectors();
  const targetVector = index ? vectorOf(index, target.L_ListingID) : null;
  const sameCity = new Set(names.map(key));
  const listings = deps.vocab.cities.filter((c) => names.includes(c.name)).reduce((sum, c) => sum + c.activeListings, 0);
  const targetFacts = { ...factsOf(target), bigCity: listings >= BIG_CITY_LISTINGS };
  const targetPlace = `${key(target.L_Address)}|${key(target.L_City)}`;
  const seen = new Set<string>();
  const scored: { row: CandidateRow; points: Points; facts: Facts; withinCap: boolean }[] = [];
  for (const row of rows) {
    if (seen.has(row.L_ListingID)) continue; // a listing stored twice
    seen.add(row.L_ListingID);
    if (key(target.L_Address) && `${key(row.L_Address)}|${key(row.L_City)}` === targetPlace) continue; // the same home relisted
    const facts = factsOf(row);
    // Another spelling of the target's city is the same city.
    if (sameCity.has(key(facts.city))) facts.city = target.L_City;
    const vector = targetVector && index ? vectorOf(index, row.L_ListingID) : null;
    const cosine = targetVector && vector ? dot(targetVector, vector) : null;
    scored.push({ row, facts, points: scoreCandidate(targetFacts, facts, cosine), withinCap: withinPriceCap(targetFacts.price, facts.price) });
  }
  scored.sort(
    (a, b) =>
      Number(b.withinCap) - Number(a.withinCap) ||
      b.points.total - a.points.total ||
      b.points.description - a.points.description ||
      (a.row.L_ListingID < b.row.L_ListingID ? -1 : a.row.L_ListingID > b.row.L_ListingID ? 1 : 0),
  );
  return { scored, factsOnly: !targetVector, targetFacts };
}

/**
 * The 5 active listings most like the one the user means, with why each is
 * similar, and a price check of that listing against similar sold homes.
 */
export async function recommend(deps: RecommendDeps, sessionKey: string, input: unknown, realText?: string): Promise<RecommendResult> {
  const result = await recommendFor(deps, sessionKey, input, realText);
  const decline = declineFirst(realText, input, result.instruction);
  return decline ? { ...result, ...decline } : result;
}

/**
 * Which listing a tool call means: a card number the user said ("the second
 * one") beats the model's card number; an MLS number or address is kept.
 */
export function listingRef(input: unknown, realText?: string): unknown {
  const fields = input && typeof input === "object" ? (input as { listing?: unknown; text?: unknown }) : {};
  const message = realText ?? (typeof fields.text === "string" ? fields.text : "");
  const said = cardNumberInMessage(message);
  const sentCardNumber = typeof fields.listing !== "string" || !fields.listing.trim() || /^\d{1,2}$/.test(fields.listing.trim());
  return said !== null && sentCardNumber ? String(said) : fields.listing;
}

async function recommendFor(deps: RecommendDeps, sessionKey: string, input: unknown, realText?: string): Promise<RecommendResult> {
  const found = await findTarget(deps, sessionKey, listingRef(input, realText));
  if (found.outcome === "ambiguous") {
    return {
      outcome: "ambiguous",
      candidates: found.candidates,
      instruction: "Several homes match that address. List `candidates` (address, city, MLS#) and ask which one they mean.",
    };
  }
  if (found.outcome !== "ok") return { outcome: found.outcome, instruction: found.reason };

  const target = found.target;
  const address = target.L_Address ?? "this home";
  const city = target.L_City?.trim() ?? "";
  const names = city ? cityNames(deps, city) : [];
  const summary = { listingId: target.L_ListingID, address, city, mls: target.L_DisplayId ?? "" };

  const rows = await deps.db.query<CandidateRow>(recommendCandidates(target.L_Type_ || null, target.L_ListingID));
  const { scored, factsOnly, targetFacts } = rank(deps, target, rows, names);
  const pool = scored.slice(0, CARD_POOL);
  const cards = pool.length ? await deps.db.query<ListingRow & { L_ListingID: string }>(listingsByIds(pool.map((s) => s.row.L_ListingID))) : [];
  const cardOf = new Map(cards.map((c) => [c.L_ListingID, c]));

  const texts = [stripContacts(target.L_Remarks ?? "")];
  const matches: RecommendMatch[] = [];
  for (const { row, points, facts } of pool) {
    const card = cardOf.get(row.L_ListingID);
    if (!card) continue; // left the table since the candidates were read
    const remarks = stripContacts(card.L_Remarks ?? "");
    if (texts.some((earlier) => similarRemarks(earlier, remarks))) continue; // the target relisted, or a near-copy shown already
    texts.push(remarks);
    const because = similarBecause(targetFacts, facts, points);
    matches.push({
      listingId: row.L_ListingID,
      card: `${formatCard(card, matches.length + 1)}\n${CARD_INDENT}Similar because: ${because.join(", ") || "the closest available"}`,
      remarks: remarks.slice(0, MATCH_REMARKS_CHARS),
      points,
      because,
    });
    if (matches.length === RECOMMEND_RESULTS) break;
  }

  const check = await checkPrice(deps, target, names);
  const checkText = priceCheckSentence(check, address, city);
  if (!matches.length) {
    return {
      outcome: "no_matches",
      target: summary,
      priceCheck: check,
      priceCheckText: checkText,
      instruction:
        `Say no other ${target.L_Type_ ? "home of the same type" : "home"} like ${address} is for sale right now, ` +
        "then give `priceCheckText` word for word, and offer a new search.",
    };
  }

  deps.store.saveShown(sessionKey, matches.map((m, i) => ({ n: i + 1, listingId: m.listingId })));
  const notes = [
    factsOnly ? "These were matched on the facts only (price, beds, city, size): say so in one short sentence." : "",
    target.L_Type_ ? "" : "The listing has no home type, so homes of every type were considered: say so in one short sentence.",
  ].filter(Boolean);
  return {
    outcome: "ok",
    target: summary,
    matches,
    text: matches.map((m) => m.card).join("\n\n"),
    priceCheck: check,
    priceCheckText: checkText,
    factsOnly,
    instruction: [
      `Start with one line: "Homes like ${address}:". Then send \`text\` exactly as it is, with each card's "Similar because" line. ${KEEP_CARDS}`,
      ...notes,
      "You may add under a card one short phrase copied exactly from that listing's `remarks` that shows what it shares with " +
        `${address}. Never quote remarks about who lives nearby, families or kids, safety, schools or places of worship.`,
      "Then give `priceCheckText` word for word. Never call a price high, low, a good deal or what it is worth, and never suggest an offer.",
      "If the user asked only whether the home is priced fairly, give only `priceCheckText`, then offer to show similar homes.",
    ].join(" "),
  };
}
