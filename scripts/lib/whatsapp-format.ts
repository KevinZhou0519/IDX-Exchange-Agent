// Checks a reply against what WhatsApp can show well: listing cards sent
// exactly as the tools wrote them (Gemini sometimes turned them into bullets
// and merged lines), and no Markdown tables or headings.

const HEADER = /^\*\*(\d+)\. (.+?), .+\*\*$/;
const WHY_SENTENCE = /^This home\b/i;

const tidy = (line: string) => line.replace(/ /g, " ").replace(/\s+/g, " ").trim();

type Card = { n: number; address: string; lines: string[] };

/** The cards in a tool's text: blocks starting with a bold "**N. address, city**" line. */
function cardsIn(text: string): Card[] {
  return text.split(/\n\s*\n/).flatMap((block) => {
    const lines = block.split("\n").map(tidy).filter(Boolean);
    const header = HEADER.exec(lines[0] ?? "");
    return header ? [{ n: Number(header[1]), address: header[2], lines }] : [];
  });
}

/**
 * Cards from this turn's tool texts that the reply shows differently. A card
 * the reply leaves out is fine (a price-check-only answer skips them); a card
 * whose address appears without its exact header was rewritten. Under the
 * header one "This home …" sentence may come first; lines after the card are free.
 * Only the turn's last tool text with cards counts: earlier ones (a page
 * fetched to find "the ninth one", a search before its retry) aren't sent.
 */
export function cardProblems(reply: string, toolTexts: string[]): string[] {
  const lines = reply.split("\n").map(tidy).filter(Boolean);
  const problems: string[] = [];
  const shown = toolTexts.map(cardsIn).filter((cards) => cards.length).at(-1) ?? [];
  for (const card of shown) {
    const at = lines.indexOf(card.lines[0]);
    if (at < 0) {
      if (lines.some((line) => line.includes(card.address))) problems.push(`card ${card.n} (${card.address}) was rewritten`);
      continue;
    }
    let next = at + 1;
    if (WHY_SENTENCE.test(lines[next] ?? "")) next++;
    for (const expected of card.lines.slice(1)) {
      const got = lines[next++];
      if (got !== expected) {
        problems.push(`card ${card.n}: expected "${expected}", got "${got ?? "nothing"}"`);
        break;
      }
    }
  }
  return problems;
}

/** Markdown WhatsApp can't show: headings and tables. */
export function formatProblems(reply: string): string[] {
  const problems: string[] = [];
  if (/^\s*#{1,6}\s/m.test(reply)) problems.push("a heading");
  if (/^\s*\|?\s*:?-{3,}:?\s*\|/m.test(reply)) problems.push("a table");
  return problems;
}
