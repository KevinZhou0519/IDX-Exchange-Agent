// "Tell me more about the second one": everything we have on one listing. It
// finds the listing the way similar homes do (card number, MLS number or
// address) and doesn't change which cards were shown last.
import { KEEP_CARDS, formatDetails, type DetailRow } from "./cards.ts";
import { findTarget, listingRef, type TargetCandidate } from "./recommend.ts";
import type { SearchDeps } from "./search.ts";
import { detailsById } from "./sql.ts";

export type DetailsResult = {
  outcome: "ok" | "needs_listing" | "not_found" | "ambiguous";
  listingId?: string;
  text?: string;
  candidates?: TargetCandidate[];
  instruction: string;
};

export async function listingDetails(deps: SearchDeps, sessionKey: string, input: unknown, realText?: string): Promise<DetailsResult> {
  const ref = listingRef(input, realText);
  const found = await findTarget(deps, sessionKey, ref);
  if (found.outcome === "ambiguous") {
    return {
      outcome: "ambiguous",
      candidates: found.candidates,
      instruction: "Several homes match that address. List `candidates` (address, city, MLS#) and ask which one they mean.",
    };
  }
  if (found.outcome !== "ok") return { outcome: found.outcome, instruction: found.reason };
  const [row] = await deps.db.query<DetailRow>(detailsById(found.target.L_ListingID));
  if (!row) return { outcome: "not_found", instruction: "That home is no longer for sale. Offer a new search." };
  const card = typeof ref === "string" && /^\d{1,2}$/.test(ref.trim()) ? Number(ref.trim()) : null;
  return {
    outcome: "ok",
    listingId: row.L_ListingID ?? undefined,
    text: formatDetails(row, card),
    instruction:
      `Send \`text\` exactly as it is. ${KEEP_CARDS} Answer a question about one of its facts from \`text\` only; if it isn't there, ` +
      "say the listing doesn't say. Then offer a price check (\"is it priced fairly?\") or homes like this one, both with mls_recommend.",
  };
}
