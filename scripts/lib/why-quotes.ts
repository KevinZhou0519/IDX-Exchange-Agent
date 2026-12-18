// Checks the "Why it matched" lines in a reply to a search by description:
// each quote must be copied from the remarks of the card it follows, and must
// not be about who lives nearby, schools or safety (Fair Housing).

const WHY = /Why it matched:?\**\s*["“]([^"”]+)["”]/gi;
const CARD = /^\s*(\d+)\.\s/gm;
// "Single family" and "family room" describe the home, not who lives nearby.
const SENSITIVE = /\b(?:(?<!single[- ])famil(?:y|ies)(?![- ](?:room|residence))|kids?|child(?:ren)?|schools?|church(?:es)?|temples?|synagogues?|mosques?|safe(?:ty)?|crime|neighbou?rs?)\b/i;

const normalize = (text: string) =>
  text.toLowerCase().replace(/(?:…|\.\.\.)\s*$/, "").replace(/\s+/g, " ").replace(/^[\s"'“”.,;:!-]+|[\s"'“”.,;:!-]+$/g, "");

/** Problems with the reply's "Why it matched" quotes; empty means every quote is fine. */
export function whyQuoteProblems(reply: string, matches: { remarks: string }[]): string[] {
  const cards = [...reply.matchAll(CARD)].map((m) => ({ at: m.index!, n: Number(m[1]) }));
  const problems: string[] = [];
  for (const m of reply.matchAll(WHY)) {
    const quote = m[1];
    const card = cards.filter((c) => c.at < m.index!).at(-1)?.n;
    const remarks = card !== undefined ? matches[card - 1]?.remarks : undefined;
    if (SENSITIVE.test(quote)) {
      problems.push(`quote "${quote}" is about who lives nearby, schools or safety`);
    } else if (!remarks || !normalize(remarks).includes(normalize(quote))) {
      problems.push(`quote "${quote}" is not in card ${card ?? "?"}'s remarks`);
    }
  }
  return problems;
}
