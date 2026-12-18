// Checks why each home matched a search by description. The reply puts one
// sentence right under a card's address ('This home in Sampleton has "…"'),
// quoting that card's remarks; the quote must be copied from them, the
// sentence must end with the quote, and the quote must not be about who lives
// nearby, schools or safety (Fair Housing). The older 'Why it matched: "…"'
// line is still checked the same way.

const CARD = /^\s*\**(\d+)\.\s/;
const SENTENCE = /^[\s ]*This home\b/i;
const QUOTE = /["“]([^"”]+)["”]/;
const ENDS_WITH_QUOTE = /["“][^"”]+["”][\s.!…]*$/;
const OLD_LINE = /Why it matched:?\**\s*["“]([^"”]+)["”]/i;
// "Single family" and "family room" describe the home, not who lives nearby.
const SENSITIVE = /\b(?:(?<!single[- ])famil(?:y|ies)(?![- ](?:room|residence))|kids?|child(?:ren)?|schools?|church(?:es)?|temples?|synagogues?|mosques?|safe(?:ty)?|crime|neighbou?rs?)\b/i;

const normalize = (text: string) =>
  text.toLowerCase().replace(/(?:…|\.\.\.)\s*$/, "").replace(/\s+/g, " ").replace(/^[\s"'“”.,;:!-]+|[\s"'“”.,;:!-]+$/g, "");

/** Problems with the reply's why-it-matched quotes; empty means every one is fine. */
export function whyQuoteProblems(reply: string, matches: { remarks: string }[]): string[] {
  const problems: string[] = [];
  let card: number | undefined;
  let previous = "";
  for (const line of reply.split("\n")) {
    const header = CARD.exec(line);
    if (header) card = Number(header[1]);
    const sentence = SENTENCE.test(line);
    const quote = (sentence ? QUOTE.exec(line) : OLD_LINE.exec(line))?.[1];
    if (quote !== undefined) {
      const remarks = card !== undefined ? matches[card - 1]?.remarks : undefined;
      if (sentence && !CARD.test(previous)) problems.push(`card ${card ?? "?"}'s why sentence is not right under its address`);
      if (sentence && !ENDS_WITH_QUOTE.test(line)) problems.push(`card ${card ?? "?"}'s why sentence adds words after the quote`);
      if (SENSITIVE.test(quote)) {
        problems.push(`quote "${quote}" is about who lives nearby, schools or safety`);
      } else if (!remarks || !normalize(remarks).includes(normalize(quote))) {
        problems.push(`quote "${quote}" is not in card ${card ?? "?"}'s remarks`);
      }
    }
    if (line.trim()) previous = line;
  }
  return problems;
}
