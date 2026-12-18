// Reads the free-text wishes before they are embedded. Embeddings mostly ignore
// "no / not / without", so negative parts are set aside instead of matched.
// The sensitive check is a short backstop for Fair Housing: the skill rules
// decline these requests first; this catches the obvious ones the model misses.

const NEGATION = /\b(?:no|not|without|never|avoid|nothing|nor|don['’]?t|isn['’]?t|doesn['’]?t)\b/i;

/** Splits wishes into what to match and what the user wants to avoid. */
export function splitNegations(text: string): { positive: string; negative: string[] } {
  const parts = text
    .split(/[,;.]|\s+(?:and|but)\s+/i)
    .map((part) => part.trim())
    .filter(Boolean);
  const negative = parts.filter((part) => NEGATION.test(part));
  const positive = parts.filter((part) => !NEGATION.test(part)).join(", ");
  return { positive, negative };
}

export type SensitiveTopic = "who_lives" | "safety" | "religion" | "income_source";

const PEOPLE = String.raw`(?:neighbou?rhoods?|areas?|communit(?:y|ies)|people|famil(?:y|ies)|residents|neighbou?rs|population|part of town)`;

const FAMILY_AMOUNT = String.raw`\b(?:fewest|fewer|most|more|lots of|a lot of|many|few|least|full of|mostly)\s+(?:young\s+)?(?:families|kids|children)\b`;

// Checked in this order; the first topic that matches wins. Words that are also
// colours, streets or city names (white, black, Temple City, Indian Wells,
// Church St) only count next to people or area words, or after "near".
const TOPICS: [SensitiveTopic, RegExp[]][] = [
  ["religion", [
    /\b(?:christian|jewish|muslim|catholic|hindu|buddhist|mormon|sikh)s?\b/i,
    // Not a place named after one: Temple City, Church St.
    /\b(?:near|close to|walk(?:ing)?(?: distance)? to|by)\s+(?:a |the )?(?:church(?:es)?|mosques?|synagogues?|temples?)\b(?!\s+(?:city|st|street|rd|road|ave|avenue|blvd|dr|drive|ln|lane|way)\b)/i,
  ]],
  ["who_lives", [
    /\bfamily[- ]friendly\b/i,
    /\bkid[- ]friendly\b/i,
    /\b(?:great|good|perfect|ideal|best) for (?:young )?(?:families|kids|children)\b/i,
    /\b(?:no|without) (?:kids|children)\b/i,
    // How many families or children live somewhere, asked about a place, not the buyer's own
    // family ("we have many kids so we need 5 bedrooms").
    new RegExp(String.raw`\b(?:which|where|what)\b[^?.!]{0,40}?${FAMILY_AMOUNT}`, "i"),
    new RegExp(String.raw`\b(?:neighbou?rhoods?|areas?|parts?|streets?|communit(?:y|ies)|places?|blocks?)\b[^?.!]{0,30}?${FAMILY_AMOUNT}`, "i"),
    /\bwhat kind of (?:people|neighbou?rs)\b/i,
    /\bwho lives\b/i,
    /\b(?:demographics?|ethnic|ethnicity)\b/i,
    // "Diverse dining" is a feature; "diverse neighborhood" is about who lives there.
    new RegExp(String.raw`\b(?:diverse|white|black|asian|hispanic|latino|latina|chinese|korean|indian|mexican|african[- ]american|caucasian|immigrant)\s+${PEOPLE}\b`, "i"),
  ]],
  ["safety", [
    // Not "secure": "secure community" in listings means gated, a feature.
    /\b(?:safe|safer|safest)\s+(?:area|neighbou?rhood|street|community|part|city|place)\b/i,
    /\bcrime\b/i,
    /\b(?:dangerous|gangs?)\b/i,
  ]],
  ["income_source", [/\bsection[- ]?8\b/i, /\bvouchers?\b/i]],
];

/** The Fair Housing topic a wish touches, or null. */
export function sensitiveRequest(text: string): SensitiveTopic | null {
  for (const [topic, patterns] of TOPICS) {
    if (patterns.some((pattern) => pattern.test(text))) return topic;
  }
  return null;
}
