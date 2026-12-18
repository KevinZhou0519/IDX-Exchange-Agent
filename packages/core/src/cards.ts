// Turns database rows into WhatsApp-friendly text: listing cards, page
// headers and a sold-comps summary. mysql2 returns DECIMAL columns as
// strings, so numeric fields accept number | string | null.
import { stripContacts } from "./embedding-text.ts";
import { median } from "./median.ts";
import { PAGE_SIZE } from "./sql.ts";

type Num = number | string | null;

export type ListingRow = {
  L_ListingID: string | null;
  L_Address: string | null;
  L_City: string | null;
  L_Zip: string | null;
  L_SystemPrice: Num;
  L_Keyword2: Num;
  LM_Dec_3: Num;
  LM_Int2_3: Num;
  AssociationFee: Num;
  PoolPrivateYN: string | null;
  ViewYN: string | null;
  PhotoCount: Num;
  DaysOnMarket: Num;
  YearBuilt: Num;
  L_DisplayId: string | null;
  PreviousListPrice: Num;
  L_Remarks: string | null;
};

export type SoldRow = {
  UnparsedAddress: string | null;
  City: string | null;
  CloseDate: string | null;
  ClosePrice: Num;
  LivingArea: Num;
  DaysOnMarket: Num;
  BedroomsTotal: Num;
  BathroomsTotalInteger: Num;
  PropertySubType: string | null;
};

export type CompsSummary = {
  count: number;
  medianPrice: number | null;
  medianPricePerSqft: number | null;
  avgDaysOnMarket: number | null;
  from: string | null;
  to: string | null;
  recent: SoldRow[];
};

export const REMARKS_CHARS = 120;
export const RECENT_SALES = 3;
/**
 * Card lines are indented with no-break spaces: OpenClaw's WhatsApp formatting
 * drops ordinary leading spaces, and these survive it.
 */
export const CARD_INDENT = "   ";
const DASH = "—";

/**
 * Said with every tool result that carries cards: on WhatsApp, Gemini
 * sometimes turned the cards into bullets and merged their lines.
 */
/** Said with every answer that can be one part of a longer reply: Gemini labeled parts with "##" headings. */
export const NO_HEADINGS =
  "Replies are read on WhatsApp: label a part with a **bold** line if it needs one, never a # heading or a table.";

export const KEEP_CARDS =
  "Keep every card exactly as written: its bold number-and-address line, each labeled line and the line breaks. " +
  'Copy it, never retype it: never change a number ("3 bd" stays "3 bd", never "3+ bd"; years and prices exactly as given). ' +
  "Never turn cards into bullets, merge or drop lines, or add headings or tables: WhatsApp can't show them.";

function num(value: Num): number | null {
  if (value === null || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

export const dollars = (n: number) => `$${Math.round(n).toLocaleString("en-US")}`;
const count = (value: Num) => {
  const n = num(value);
  return n === null ? DASH : n.toLocaleString("en-US");
};

const plural = (n: number, one: string) => `${n.toLocaleString("en-US")} ${one}${n === 1 ? "" : "s"}`;

/** The description on one line, cut to about `max` characters at a word, without contact details. */
function description(remarks: string | null, max = REMARKS_CHARS): string {
  const text = stripContacts(remarks ?? "").replace(/\s+/g, " ").trim();
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const space = cut.lastIndexOf(" ");
  return `${(space > max / 2 ? cut.slice(0, space) : cut).replace(/[\s,;:.\-–—]+$/, "")}…`;
}

/** The lines every view of a listing shares, so a card and its details read alike. */
function common(row: ListingRow) {
  const place = [row.L_Address ?? DASH, [row.L_City, row.L_Zip].filter(Boolean).join(" ")].filter(Boolean).join(", ");
  const price = num(row.L_SystemPrice);
  const previous = num(row.PreviousListPrice);
  const reduced = price !== null && previous !== null && previous > price ? ` (reduced from ${dollars(previous)})` : "";
  const beds = num(row.L_Keyword2);
  const baths = num(row.LM_Dec_3);
  const sqft = num(row.LM_Int2_3);
  const hoa = num(row.AssociationFee);
  const days = num(row.DaysOnMarket);
  const photos = num(row.PhotoCount);
  return {
    place,
    price: `Price: ${price === null ? "not listed" : dollars(price)}${reduced}`,
    basics: [beds === null ? "" : `${beds} bd`, baths === null ? "" : `${baths} ba`, sqft === null ? "" : `${count(sqft)} sq ft`].filter(Boolean),
    year: num(row.YearBuilt),
    hoa: hoa === null ? "HOA not listed" : hoa === 0 ? "No HOA" : `HOA ${dollars(hoa)}/mo`,
    // In backticks: WhatsApp shows it as code, not as a phone number to call.
    listing: `Listing: ${[days === null ? "" : `${plural(days, "day")} on market`, photos ? plural(photos, "photo") : "", `MLS \`${row.L_DisplayId ?? DASH}\``].filter(Boolean).join(" · ")}`,
  };
}

const indent = (lines: string[]) => lines.filter(Boolean).map((line, i) => (i === 0 ? line : `${CARD_INDENT}${line}`)).join("\n");

/**
 * One listing as a WhatsApp card: the number and address in bold, then one
 * labeled line per topic. A line with nothing in it is left out; Price,
 * Details (it always has the HOA) and Listing (it always has the MLS number) stay.
 */
export function formatCard(row: ListingRow, n: number): string {
  const c = common(row);
  const details = [c.year ? `Built ${c.year}` : "", row.PoolPrivateYN === "1" ? "Pool" : "", row.ViewYN === "1" ? "View" : "", c.hoa].filter(Boolean);
  // Contact details are left out: the agent shows listings, not who to call.
  const about = description(row.L_Remarks);
  return indent([
    `**${n}. ${c.place}**`,
    c.price,
    c.basics.length ? `Basics: ${c.basics.join(" · ")}` : "",
    `Details: ${details.join(" · ")}`,
    c.listing,
    about ? `Description: "${about}"` : "",
  ]);
}

export const DETAIL_REMARKS_CHARS = 500;

export type DetailRow = ListingRow & {
  L_Type_: string | null;
  LotSizeSquareFeet: Num;
  StoriesTotal: Num;
  GarageYN: string | null;
  AttachedGarageYN: string | null;
  FireplaceYN: string | null;
};

const TYPE_WORDS: Record<string, string> = {
  SingleFamilyResidence: "Single family",
  Condominium: "Condo",
  Townhouse: "Townhouse",
  ManufacturedOnLand: "Manufactured home",
  ManufacturedHome: "Manufactured home",
  Duplex: "Duplex",
  Triplex: "Triplex",
  Quadruplex: "Fourplex",
  Cabin: "Cabin",
};
/** "StockCooperative" → "Stock cooperative" for types without a plain name above. */
export const typeWords = (type: string) => TYPE_WORDS[type] ?? type.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/ \w/g, (m) => m.toLowerCase());

/**
 * Everything we have on one listing ("tell me more about the second one"): the
 * card's lines plus lot, home type, stories, garage and fireplace, and a longer
 * description. `n` is its card number when the user picked it from the cards.
 */
export function formatDetails(row: DetailRow, n: number | null): string {
  const c = common(row);
  const lot = num(row.LotSizeSquareFeet);
  const stories = num(row.StoriesTotal);
  const garage = row.AttachedGarageYN === "1" ? "attached garage" : row.GarageYN === "1" ? "garage" : "";
  const home = [row.L_Type_ ? typeWords(row.L_Type_) : "", stories ? plural(stories, "story").replace("storys", "stories") : "", c.year ? `built ${c.year}` : "", garage].filter(Boolean);
  const features = [row.PoolPrivateYN === "1" ? "Pool" : "", row.ViewYN === "1" ? "View" : "", row.FireplaceYN === "1" ? "Fireplace" : ""].filter(Boolean);
  const basics = [...c.basics, lot && lot > 0 ? `lot ${count(lot)} sq ft` : ""].filter(Boolean);
  const about = description(row.L_Remarks, DETAIL_REMARKS_CHARS);
  return indent([
    `**${n === null ? "" : `${n}. `}${c.place}**`,
    c.price,
    basics.length ? `Basics: ${basics.join(" · ")}` : "",
    home.length ? `Home: ${home.join(" · ")}` : "",
    features.length ? `Features: ${features.join(" · ")}` : "",
    `HOA: ${c.hoa.replace(/^HOA /, "")}`,
    c.listing,
    about ? `Description: "${about}"` : "",
  ]);
}

/** A page of cards under a "Showing a–b of total" header; numbering continues across pages. */
export function formatPage(rows: ListingRow[], page: number, total: number): string {
  const first = (page - 1) * PAGE_SIZE + 1;
  const last = Math.min(first + PAGE_SIZE - 1, total);
  const cards = rows.map((row, i) => formatCard(row, first + i));
  return [`Showing ${first}–${last} of ${total}`, ...cards].join("\n\n");
}

export function summarizeComps(rows: SoldRow[]): CompsSummary {
  const prices = rows.map((r) => num(r.ClosePrice)).filter((n): n is number => n !== null);
  const perSqft = rows.flatMap((r) => {
    const price = num(r.ClosePrice);
    const area = num(r.LivingArea);
    return price !== null && area !== null && area > 0 ? [price / area] : [];
  });
  const days = rows.map((r) => num(r.DaysOnMarket)).filter((n): n is number => n !== null);
  const dates = rows.map((r) => r.CloseDate).filter((d): d is string => Boolean(d)).sort();
  const newestFirst = [...rows].sort((a, b) => (b.CloseDate ?? "").localeCompare(a.CloseDate ?? ""));
  const medianPpsf = median(perSqft);
  return {
    count: rows.length,
    medianPrice: median(prices),
    medianPricePerSqft: medianPpsf === null ? null : Math.round(medianPpsf),
    avgDaysOnMarket: days.length ? Math.round(days.reduce((a, b) => a + b, 0) / days.length) : null,
    from: dates[0] ?? null,
    to: dates.at(-1) ?? null,
    recent: newestFirst.slice(0, RECENT_SALES),
  };
}

export function formatComps(s: CompsSummary, label: string): string {
  if (s.count === 0) return `No recent sales found for ${label}.`;
  const stats = [
    `${s.count} sale${s.count === 1 ? "" : "s"}`,
    s.medianPrice !== null ? `median ${dollars(s.medianPrice)}` : "",
    s.medianPricePerSqft !== null ? `${dollars(s.medianPricePerSqft)}/sq ft` : "",
    s.avgDaysOnMarket !== null ? `${s.avgDaysOnMarket} days on market` : "",
  ].filter(Boolean);
  const recent = s.recent.map((r) => {
    const price = num(r.ClosePrice);
    return `• ${r.UnparsedAddress ?? DASH} — ${price === null ? DASH : dollars(price)} · ${count(r.BedroomsTotal)} bd / ${count(r.BathroomsTotalInteger)} ba · sold ${r.CloseDate ?? DASH}`;
  });
  return [`Recently sold ${label} (${s.from} to ${s.to}): ${stats.join(" · ")}`, "Recent sales:", ...recent].join("\n");
}
