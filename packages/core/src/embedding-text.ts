// The text each listing is embedded from. Contact details are removed first:
// they say nothing about the home and must not be sent to a provider.
import { createHash } from "node:crypto";

export type EmbedListingRow = {
  L_ListingID: string | null;
  L_Type_: string | null;
  L_City: string | null;
  L_Keyword2: number | null;
  LM_Dec_3: number | string | null;
  LM_Int2_3: number | null;
  YearBuilt: number | null;
  L_Remarks: string | null;
};

/** `full` puts the listing facts before the remarks; `remarks` is the remarks alone. */
export type TextFormat = "full" | "remarks";

/** Well under every provider's per-input limit; remarks are capped at 4,000 characters anyway. */
export const MAX_TEXT_CHARS = 6000;

const URL = /\bhttps?:\/\/\S+|\bwww\.\S+/gi;
const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;
// US numbers with or without +1, brackets, dots, dashes or spaces. Prices and
// sizes use commas, so they never match.
const PHONE = /(?:\+?1[\s.-]?)?(?:\(\d{3}\)|\b\d{3})[\s.-]?\d{3}[\s.-]?\d{4}\b/g;

export function stripContacts(text: string): string {
  return text.replace(URL, " ").replace(EMAIL, " ").replace(PHONE, " ").replace(/\s+/g, " ").trim();
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
const typeWords = (type: string) => type.replace(/([a-z])([A-Z])/g, "$1 $2");

function facts(row: EmbedListingRow): string {
  const sentences: string[] = [];
  const type = row.L_Type_?.trim() ? typeWords(row.L_Type_.trim()) : "Home";
  sentences.push(row.L_City?.trim() ? `${type} in ${row.L_City.trim()}, CA.` : `${type}.`);
  const rooms: string[] = [];
  if (row.L_Keyword2 !== null) rooms.push(plural(row.L_Keyword2, "bed"));
  const baths = row.LM_Dec_3 === null ? null : Number(row.LM_Dec_3);
  if (baths !== null && Number.isFinite(baths)) rooms.push(plural(baths, "bath"));
  if (rooms.length) sentences.push(`${rooms.join(", ")}.`);
  if (row.LM_Int2_3) sentences.push(`${row.LM_Int2_3.toLocaleString("en-US")} sq ft.`);
  if (row.YearBuilt) sentences.push(`Built ${row.YearBuilt}.`);
  return sentences.join(" ");
}

/** The text to embed, or null when the remarks have nothing left to match on. */
export function listingText(row: EmbedListingRow, format: TextFormat): string | null {
  const remarks = stripContacts(row.L_Remarks ?? "");
  if (!remarks) return null;
  const text = format === "full" ? `${facts(row)} ${remarks}` : remarks;
  return text.slice(0, MAX_TEXT_CHARS).trim();
}

export function textHash(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}
