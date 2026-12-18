// The conversational search: each message updates the chat's saved search,
// then the planner decides whether to show cards, ask a question, or suggest
// loosening a filter. The tools in the OpenClaw plugin call these three
// functions with the chat's session key.
import { formatComps, formatPage, summarizeComps, type CompsSummary, type ListingRow, type SoldRow } from "./cards.ts";
import type { Db } from "./db.ts";
import { FILTER_FIELDS, type Extraction, type ResolvedFilters, type ResolveResult } from "./filters.ts";
import { applyUpdate } from "./merge.ts";
import { planNext, type Counter, type NextAction } from "./planner.ts";
import { decideOutcome, resolveExtraction, summarize } from "./resolve.ts";
import { listingsPage, PAGE_SIZE, soldComps } from "./sql.ts";
import type { SearchStore } from "./store.ts";
import { validateExtraction } from "./validate.ts";
import type { Vocabulary } from "./vocab.ts";

export type SearchDeps = { store: SearchStore; db: Db; counter: Counter; vocab: Vocabulary };

/** The checked update plus the whole saved search and what to do next. */
export type UpdateResult = ResolveResult & {
  saved: ResolvedFilters;
  next?: NextAction;
  text?: string;
  /** True when this message changed an earlier search; false for a new one. */
  refined?: boolean;
};

/**
 * A message that names a city and something more ("3 bed homes in Pasadena
 * under $1.5M") is a new search, so filters from an earlier one (a pool, a
 * description) don't carry over unseen. A city alone ("what about Irvine?")
 * or no city ("only houses") changes the earlier search.
 */
export function startsNewSearch(update: ResolvedFilters): boolean {
  if (!update.cities?.length) return false;
  return FILTER_FIELDS.some((field) => field !== "cities" && update[field] !== undefined);
}

const NO_SEARCH = "There's no current search yet. Tell me what you're looking for (a city, budget or type of home).";

/** Identifies a saved search's results (its filters), so cards it listed can be told from cards of a later search. */
export function searchKey(filters: ResolvedFilters): string {
  const { sources: _sources, ...rest } = filters;
  return JSON.stringify(rest);
}

/** One page of cards; the cards it shows become the chat's last cards shown. */
async function pageText(deps: SearchDeps, sessionKey: string, filters: ResolvedFilters, page: number, total: number): Promise<string> {
  if (total === 0) return "No listings match the current search.";
  if ((page - 1) * PAGE_SIZE >= total) return `No more results — that was all ${total}.`;
  const rows = await deps.db.query<ListingRow>(listingsPage(filters, page));
  const first = (page - 1) * PAGE_SIZE + 1;
  const search = searchKey(filters);
  const shown = rows.flatMap((row, i) => (row.L_ListingID ? [{ n: first + i, listingId: row.L_ListingID, search }] : []));
  if (shown.length) deps.store.saveShown(sessionKey, shown);
  return formatPage(rows, page, total);
}

/**
 * Checks the update, merges it into the chat's saved search and saves it,
 * without deciding what to do next. Shared by the filter and semantic searches.
 * `realText` is the user's actual message when the plugin captured it; quotes
 * are then checked against it instead of the model's copy in `input.text`.
 */
export function saveUpdate(
  deps: Pick<SearchDeps, "store" | "vocab">,
  sessionKey: string,
  input: Extraction,
  realText?: string,
): UpdateResult {
  const invalid = validateExtraction(input);
  if (invalid.length) {
    // Misnamed or malformed fields: change nothing, so the retry starts clean.
    const saved = deps.store.get(sessionKey)?.filters ?? { sources: {} };
    const given = (input as { attempt?: unknown } | null)?.attempt;
    const attempt = Number.isInteger(given) ? (given as number) : 1;
    return { outcome: decideOutcome(invalid, attempt), attempt, filters: { sources: {} }, issues: invalid, saved, summary: summarize(saved) };
  }
  const resolved = resolveExtraction(realText ? { ...input, text: realText } : input, deps.vocab);
  // resolved.filters holds only the fields that passed their checks.
  const before = deps.store.get(sessionKey)?.filters;
  const fresh = (input.reset ?? false) || startsNewSearch(resolved.filters);
  const saved = applyUpdate(before, resolved.filters, input.remove ?? [], fresh);
  deps.store.save(sessionKey, saved);
  return { ...resolved, saved, summary: summarize(saved), refined: !fresh && !!before };
}

export async function updateSearch(
  deps: SearchDeps,
  sessionKey: string,
  input: Extraction,
  realText?: string,
): Promise<UpdateResult> {
  const result = saveUpdate(deps, sessionKey, input, realText);
  const { outcome, saved } = result;
  // A refinement of a search by description: the description search shows the homes, ranked; no cards from here.
  const byDescription = !!saved.wishes && !(input as Partial<Extraction> | null)?.reset;
  if (!byDescription && (outcome === "ok" || outcome === "needs_confirmation")) {
    result.next = await planNext(saved, deps.counter);
    if (result.next.action === "show") result.text = await pageText(deps, sessionKey, saved, 1, result.next.total);
  }
  return result;
}

export async function showListings(
  deps: SearchDeps,
  sessionKey: string,
  page: number,
): Promise<{ total: number; text: string }> {
  // The schema's minimum is not enforced in Code Mode; a bad page would reach SQL as OFFSET.
  if (!Number.isInteger(page) || page < 1) return { total: 0, text: "Page numbers start at 1 (1 is the first 5 results)." };
  const saved = deps.store.get(sessionKey);
  if (!saved) return { total: 0, text: NO_SEARCH };
  deps.store.save(sessionKey, saved.filters); // activity keeps the search alive
  const total = await deps.counter.count(saved.filters);
  return { total, text: await pageText(deps, sessionKey, saved.filters, page, total) };
}

export async function showSoldComps(
  deps: SearchDeps,
  sessionKey: string,
): Promise<{ summary: CompsSummary | null; text: string }> {
  const saved = deps.store.get(sessionKey);
  if (!saved) return { summary: null, text: NO_SEARCH };
  deps.store.save(sessionKey, saved.filters);
  const rows = await deps.db.query<SoldRow>(soldComps(saved.filters));
  const summary = summarizeComps(rows);
  return { summary, text: formatComps(summary, `like "${summarize(saved.filters)}"`) };
}
