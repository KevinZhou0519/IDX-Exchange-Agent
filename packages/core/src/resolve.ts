// Checks the model's extraction against the user's words and the dataset, and
// decides what the agent does next: proceed, confirm, retry once, or ask.
import type {
  Extraction,
  Feature,
  FilterField,
  Issue,
  Outcome,
  ResolvedFilters,
  ResolveResult,
} from "./filters.ts";
import { matchCity, type MatchResult } from "./match.ts";
import { checkEvidence, checkPlausible, type PLAUSIBLE } from "./validate.ts";
import type { Vocabulary } from "./vocab.ts";

/** Below this many active listings a matched city is worth confirming. */
export const LOW_LISTINGS_THRESHOLD = 10;

type NumericField = "minPrice" | "maxPrice" | "minBeds" | "minBaths" | "minSqft" | "maxHoa";

const NUMERIC_FIELDS: Record<NumericField, { kind: "amount" | "count"; range: keyof typeof PLAUSIBLE }> = {
  minPrice: { kind: "amount", range: "price" },
  maxPrice: { kind: "amount", range: "price" },
  minBeds: { kind: "count", range: "beds" },
  minBaths: { kind: "count", range: "baths" },
  minSqft: { kind: "amount", range: "sqft" },
  maxHoa: { kind: "amount", range: "hoa" },
};

const RETRYABLE = new Set(["not_found", "evidence_mismatch", "implausible", "invalid_field", "missed_filter"]);

/**
 * Words in the user's message that name a filter. The model sometimes leaves
 * one out of its first call ("3 bed condos" sent with no bedrooms or type),
 * and the search then asks the user for what they already said.
 */
const NAMED_FILTERS: { field: "minBeds" | "types" | "maxPrice" | "pool"; also?: "excludeTypes"; words: RegExp; shape?: (said: string) => string }[] = [
  { field: "minBeds", words: /\b(?:\d+|one|two|three|four|five|six)\s*\+?\s*-?\s*(?:bed|beds|bedroom|bedrooms|bd|br)\b/i },
  // Not "open house", "guest house", "my parents' house".
  {
    field: "types",
    also: "excludeTypes",
    words: /\b(?:condos?|condominiums?|townhomes?|townhouses?|single[- ]family|(?<!\b(?:open|guest|pool|tree|coach|carriage|club|parents?'?|my|our|his|her|their)\s+)houses?)\b/i,
  },
  // A price needs "$" or k/M: "under 2000 sq ft", "less than 5 miles", "up to 3 baths" are not prices;
  // nor is an HOA limit ("HOA under $400").
  {
    field: "maxPrice",
    words: /(?<!\bhoa\s+(?:fees?\s+)?)\b(?:under|below|less than|up to|no more than|max(?:imum)?)\s+(?:\$\s?\d[\d,.]*\s*(?:k|m|mil|million)?|\d[\d,.]*\s*(?:k|m|mil|million))\b/i,
  },
  // "without a pool" and "with no pool" don't match: \bwith\s needs a space, then "a pool" or "pool".
  // A shared pool ("complex with a pool") and a pool table or pool house are not a private pool.
  {
    field: "pool",
    words: /(?<!\b(?:complex|community|building|association|hoa)\s+)\b(?:with|has|have|having)\s+(?:a\s+)?(?:private\s+|own\s+)?pool\b(?!\s+(?:table|house|hall))|\bpool\s+homes?\b/i,
    // In Code Mode the model may not have read the schema, so the shape is spelled out.
    shape: (said) => ` (pool: ${JSON.stringify({ value: true, priority: "must", evidence: said })})`,
  },
];

/** Every phrase the call quotes as evidence, plus its wishes, lower-cased: words already claimed. */
function quoted(input: Extraction): string[] {
  const evidence = (Object.values(input) as unknown[])
    .flatMap((value) => (Array.isArray(value) ? (value as unknown[]) : [value]))
    .map((item) => (item as { evidence?: unknown } | null)?.evidence)
    .filter((evidence): evidence is string => typeof evidence === "string");
  return [...evidence, ...(typeof input.wishes === "string" ? [input.wishes] : [])].map((text) => text.toLowerCase());
}

/** Where a later part of a mixed message starts: a question after punctuation or "and". */
const QUESTION_PART = /(?:^|[,;?.!]\s*|\b(?:and|also|plus)\s+)(?=(?:what|how|is|are|do|does|did|why|when|which|tell me|explain|can you|could you)\b)/i;

/**
 * The search part of the message: its first part. In "Homes in Irvine, and
 * what's the median of 3 bedroom condos there?" the second part's filter words
 * belong to another question.
 */
function searchPart(text: string): string {
  return text.split(QUESTION_PART).find((part) => part.trim()) ?? text;
}

/** On a clean first attempt, a filter the message names but the call left out. */
function missedFilters(input: Extraction): Issue[] {
  if (input.attempt !== 1) return [];
  const claimed = quoted(input);
  return NAMED_FILTERS.flatMap(({ field, also, words, shape }) => {
    const said = words.exec(searchPart(input.text))?.[0];
    const given =
      input[field] !== undefined ||
      (also !== undefined && input[also] !== undefined) ||
      input.remove?.includes(field) ||
      (said !== undefined && claimed.some((evidence) => evidence.includes(said.toLowerCase())));
    return said && !given
      ? [{ field, kind: "missed_filter" as const, input: said, message: `The message says "${said}" but the call has no ${field}${shape ? shape(said) : ""}: if the user wants that as a filter, add it; if not, send the same call again (attempt 2).` }]
      : [];
  });
}

/** A monthly amount ("$3,000/month", "per month") is rent, not a sale price. */
const MONTHLY = /(\/\s*mo(nth)?\b|\bper\s+mo(nth)?\b|\ba\s+month\b|\bmonthly\b)/i;
const RENTAL_WORDS = /\b(rent|rents|rental|rentals|renting|lease|leasing)\b/i;
const PRICE_FIELDS = ["minPrice", "maxPrice"] as const;
const CONFIRMABLE = new Set(["auto_corrected", "low_listings"]);

function describeCandidates(candidates: { value: string; activeListings: number }[]): string {
  return candidates.map((c) => `${c.value} (${c.activeListings} listings)`).join(", ");
}

/** Turns a match into an issue when it needs attention; returns null when it is clean. */
function matchIssue(field: string, input: string, match: MatchResult, label: string): Issue | null {
  if (match.kind === "ambiguous") {
    return {
      field,
      kind: "ambiguous",
      input,
      candidates: match.candidates,
      message: `"${input}" could be more than one ${label}: ${describeCandidates(match.candidates)}.`,
    };
  }
  if (match.kind === "none") {
    return {
      field,
      kind: "not_found",
      input,
      candidates: match.candidates,
      message: `No ${label} called "${input}" in the data. Closest: ${describeCandidates(match.candidates)}.`,
    };
  }
  if (match.kind === "fuzzy") {
    return {
      field,
      kind: "auto_corrected",
      input,
      message: `Read "${input}" as ${match.values.join(" / ")}.`,
    };
  }
  return null;
}

function evidenceReason(check: "not_in_message" | "value_mismatch", value: unknown): string {
  return check === "not_in_message" ? "quote is not in the message" : `quote does not support ${JSON.stringify(value)}`;
}

function evidenceIssue(field: string, input: string, evidence: string, reason: string): Issue {
  return {
    field,
    kind: "evidence_mismatch",
    input,
    message: `${field}: ${reason} (quoted "${evidence}").`,
  };
}

/**
 * What to send on a retry. The model may call a tool without reading its
 * field descriptions (Code Mode with a small catalog), so the result itself
 * says what `text` and `evidence` must be.
 */
export function retryInstruction(tool: string, issues: Issue[]): string {
  const problems = issues.map((issue) => issue.message).join(" ");
  return (
    `Call ${tool} again with attempt 2, fixing: ${problems} ` +
    "`text` is the user's whole latest message, word for word, and every `evidence` is copied from it."
  );
}

export function decideOutcome(issues: Issue[], attempt: number): Outcome {
  // Rentals and ties need the user, not another extraction.
  if (issues.some((issue) => issue.kind === "ambiguous" || issue.kind === "rental")) return "ambiguous";
  if (issues.some((issue) => RETRYABLE.has(issue.kind))) return attempt === 1 ? "needs_retry" : "ambiguous";
  if (issues.some((issue) => CONFIRMABLE.has(issue.kind))) return "needs_confirmation";
  return "ok";
}

const dollars = (n: number) => `$${n.toLocaleString("en-US")}`;

function describeFeature(name: string, feature: Feature): string {
  if (!feature.value) return `no ${name}`;
  return `${name} ${feature.priority === "must" ? "required" : "preferred"}`;
}

/** One plain sentence describing what will be searched. */
export function summarize(filters: ResolvedFilters): string {
  const head = [
    filters.minBeds !== undefined ? `${filters.minBeds}+ bed` : "",
    filters.minBaths !== undefined ? `${filters.minBaths}+ bath` : "",
    filters.types?.length ? filters.types.join(" or ") : "home",
  ]
    .filter(Boolean)
    .join(" ");
  const parts = [head];
  if (filters.cities?.length) parts[0] += ` in ${filters.cities.flatMap((c) => c.values).join(" or ")}`;
  if (filters.minPrice !== undefined && filters.maxPrice !== undefined) {
    parts.push(`${dollars(filters.minPrice)} to ${dollars(filters.maxPrice)}`);
  } else if (filters.maxPrice !== undefined) {
    parts.push(`up to ${dollars(filters.maxPrice)}`);
  } else if (filters.minPrice !== undefined) {
    parts.push(`from ${dollars(filters.minPrice)}`);
  }
  if (filters.minSqft !== undefined) parts.push(`${filters.minSqft.toLocaleString("en-US")}+ sq ft`);
  if (filters.maxHoa !== undefined) parts.push(`HOA up to ${dollars(filters.maxHoa)}`);
  if (filters.pool) parts.push(describeFeature("pool", filters.pool));
  if (filters.view) parts.push(describeFeature("view", filters.view));
  if (filters.excludeTypes?.length) parts.push(`excluding ${filters.excludeTypes.join(", ")}`);
  if (filters.wishes) parts.push(`wishes: "${filters.wishes}"`);
  return parts.join(", ");
}

export function resolveExtraction(input: Extraction, vocab: Vocabulary): ResolveResult {
  const { text, attempt } = input;
  const issues: Issue[] = [];
  const filters: ResolvedFilters = { sources: {} };
  const markSource = (field: FilterField) => {
    filters.sources[field] = "llm";
  };

  if (input.cities?.length) {
    markSource("cities");
    for (const city of input.cities) {
      const evidence = checkEvidence(text, city.evidence, city.value, "word");
      if (evidence !== "ok") {
        issues.push(evidenceIssue("cities", city.value, city.evidence, evidenceReason(evidence, city.value)));
        continue;
      }
      const match = matchCity(city.value, vocab);
      const issue = matchIssue("cities", city.value, match, "city");
      if (issue) issues.push(issue);
      if (match.kind === "exact" || match.kind === "alias" || match.kind === "fuzzy") {
        (filters.cities ??= []).push({
          values: match.values,
          input: city.value,
          match: match.kind,
          activeListings: match.activeListings,
        });
        if (match.activeListings < LOW_LISTINGS_THRESHOLD) {
          issues.push({
            field: "cities",
            kind: "low_listings",
            input: city.value,
            message: `Only ${match.activeListings} active listings are filed under ${match.values.join(" / ")}.`,
          });
        }
      }
    }
  }

  for (const field of ["types", "excludeTypes"] as const) {
    const items = input[field];
    if (!items?.length) continue;
    markSource(field);
    for (const item of items) {
      // The schema already limits the value to a dataset type name; the quote
      // only has to be the user's own words.
      const evidence = checkEvidence(text, item.evidence);
      if (evidence !== "ok") {
        issues.push(evidenceIssue(field, item.value, item.evidence, evidenceReason(evidence, item.value)));
        continue;
      }
      const types = (filters[field] ??= []);
      if (!types.includes(item.value)) types.push(item.value);
    }
  }

  const monthlyPrice = PRICE_FIELDS.map((field) => input[field]).find((item) => item && MONTHLY.test(item.evidence));
  const rental = monthlyPrice !== undefined || RENTAL_WORDS.test(text);
  if (rental) {
    issues.push({
      field: monthlyPrice ? "maxPrice" : "text",
      kind: "rental",
      input: monthlyPrice?.evidence ?? text,
      message: "This looks like a rental search; the listings are homes for sale.",
    });
  }

  for (const [field, rule] of Object.entries(NUMERIC_FIELDS) as [NumericField, (typeof NUMERIC_FIELDS)[NumericField]][]) {
    const item = input[field];
    if (!item) continue;
    markSource(field);
    // A rental budget is not a sale price; the rental issue already covers it.
    if (rental && (field === "minPrice" || field === "maxPrice")) continue;
    const evidence = checkEvidence(text, item.evidence, item.value, rule.kind);
    if (evidence !== "ok") {
      const hint =
        rule.kind === "amount" && evidence === "value_mismatch"
          ? "; quote the whole price phrase (for a range, the whole range for both min and max)"
          : "";
      issues.push(evidenceIssue(field, String(item.value), item.evidence, evidenceReason(evidence, item.value) + hint));
      continue;
    }
    if (!checkPlausible(rule.range, item.value)) {
      issues.push({
        field,
        kind: "implausible",
        input: String(item.value),
        message: `${field} ${item.value} is outside the believable range for a home sale.`,
      });
      continue;
    }
    filters[field] = item.value;
  }

  if (filters.minPrice !== undefined && filters.maxPrice !== undefined && filters.minPrice > filters.maxPrice) {
    issues.push({
      field: "maxPrice",
      kind: "implausible",
      input: String(filters.maxPrice),
      message: `Maximum price ${dollars(filters.maxPrice)} is below the minimum ${dollars(filters.minPrice)}.`,
    });
    delete filters.maxPrice;
  }

  for (const field of ["pool", "view"] as const) {
    const item = input[field];
    if (!item) continue;
    markSource(field);
    const evidence = checkEvidence(text, item.evidence, item.value, "feature");
    if (evidence !== "ok") {
      issues.push(evidenceIssue(field, String(item.value), item.evidence, evidenceReason(evidence, item.value)));
      continue;
    }
    filters[field] = { value: item.value, priority: item.priority };
  }

  if (input.wishes?.trim()) {
    markSource("wishes");
    filters.wishes = input.wishes.trim();
  }

  // Only a call with nothing else wrong: any other issue sends the model or the user back anyway.
  if (issues.length === 0) issues.push(...missedFilters(input));
  return { outcome: decideOutcome(issues, attempt), attempt, filters, issues, summary: summarize(filters) };
}
