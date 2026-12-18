// "Why it matched": a phrase copied from a listing's own description that
// mentions what the user asked for. Built in code so it is always there when the
// description has it, and never there when it doesn't.
import { sensitiveRequest } from "./wishes-text.ts";

/** Longest quote, in words; a longer sentence is cut around the matching words. */
export const QUOTE_WORDS = 14;

// Words of a wish that say nothing about the home itself.
const STOP = new Set(
  ("a an and any are as at be big by close for from good great has have home homes house houses in into is it its lots " +
    "like looking near nice of on or our place property some style styled that the their there this to very want with " +
    "would you your").split(" "),
);

// Sentences never quoted, whatever they match (Fair Housing): who lives nearby, schools, worship, safety.
const SENSITIVE = /\b(?:schools?|famil(?:y|ies)|kids|children|church(?:es)?|temples?|mosques?|synagogues?|worship|safe|safety|crime|neighbou?rs)\b/i;

function stems(wishes: string): string[] {
  const words = wishes.toLowerCase().match(/[a-z]+/g) ?? [];
  const out = words
    .filter((w) => w.length >= 3 && !STOP.has(w))
    .map((w) => (w.length > 4 && w.endsWith("es") && !w.endsWith("ses") ? w.slice(0, -2) : w.length > 3 && w.endsWith("s") ? w.slice(0, -1) : w));
  return [...new Set(out)];
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The phrase to quote, or undefined when no sentence mentions the wish. */
export function whyQuote(remarks: string, wishes: string): string | undefined {
  const keys = stems(wishes).map((s) => new RegExp(`\\b${escape(s)}`, "i"));
  if (!keys.length) return undefined;
  const sentences = remarks
    .replace(/\.(?=[A-Z])/g, ". ")
    .split(/(?<=[.!?])\s+|\s*--\s*/)
    .map((s) => s.trim().replace(/[.!?,;:\s]+$/, "").replace(/"/g, "'"))
    .filter(Boolean);
  let best: { sentence: string; hits: number } | undefined;
  for (const sentence of sentences) {
    if (SENSITIVE.test(sentence) || sensitiveRequest(sentence)) continue;
    const hits = keys.filter((k) => k.test(sentence)).length;
    if (hits && (!best || hits > best.hits)) best = { sentence, hits };
  }
  if (!best) return undefined;
  const words = best.sentence.split(/\s+/);
  if (words.length <= QUOTE_WORDS + 2) return best.sentence;
  const first = words.findIndex((w) => keys.some((k) => k.test(w)));
  const start = Math.max(0, Math.min(first - 4, words.length - QUOTE_WORDS));
  const end = Math.min(words.length, start + QUOTE_WORDS);
  const phrase = words.slice(start, end).join(" ").replace(/[.!?,;:\s]+$/, "");
  return `${start > 0 ? "…" : ""}${phrase}${end < words.length ? "…" : ""}`;
}
