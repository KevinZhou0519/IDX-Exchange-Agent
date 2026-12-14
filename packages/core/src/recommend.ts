// "More like this one": finds the listing the user means, then (Milestone 2)
// the most similar active listings and a price check.
import type { ListingRow } from "./cards.ts";
import type { SearchDeps } from "./search.ts";
import { targetByAddress, targetById, targetByMls } from "./sql.ts";

export type TargetRow = ListingRow & { L_ListingID: string; L_Type_: string | null };

export type TargetCandidate = { address: string; city: string; mls: string };

export type TargetLookup =
  | { outcome: "ok"; target: TargetRow }
  | { outcome: "needs_listing" | "not_found"; reason: string }
  | { outcome: "ambiguous"; candidates: TargetCandidate[] };

/** Most listings offered when an address matches several. */
const MAX_CANDIDATES = 3;

const CARD_NUMBER = /^\d{1,2}$/;
const MLS_NUMBER = /^(?:MLS\s*#?\s*)?(\d{6,})$/i;

const ASK = "Ask which listing they mean: its number on the last cards shown, its MLS number or its address.";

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
    return { outcome: "needs_listing", reason: `No listings have been shown in this chat yet, so card ${n} can't be found. ${ASK}` };
  }
  const card = shown.find((c) => c.n === n);
  if (!card) {
    return {
      outcome: "needs_listing",
      reason: `Card ${n} isn't among the last cards shown (${shownRange(shown.map((c) => c.n))}). ${ASK}`,
    };
  }
  const [target] = await deps.db.query<TargetRow>(targetById(card.listingId));
  return target
    ? { outcome: "ok", target }
    : { outcome: "not_found", reason: `Card ${n} is no longer for sale. Offer a new search.` };
}

async function byAddress(deps: SearchDeps, text: string): Promise<TargetLookup> {
  const comma = text.indexOf(",");
  const street = (comma < 0 ? text : text.slice(0, comma)).trim();
  const city = comma < 0 ? undefined : text.slice(comma + 1).trim() || undefined;
  if (!street) return { outcome: "needs_listing", reason: ASK };
  const rows = distinct(await deps.db.query<TargetRow>(targetByAddress(street, city, MAX_CANDIDATES + 1)));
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
