// Eval fixtures can't hold real addresses or MLS numbers (the repo is public),
// so a turn names a card from an earlier turn: {{card2.mls}}, {{card2.address}}.
// The eval fills them in at run time from the cards the tools returned.

export type SeenCard = { n: number; address: string; city: string; mls: string };

const CARD_LINE = /^\*\*(\d+)\. (.+), (.+?)(?: \d{5})?\*\*$/;
const MLS = /MLS `([^`]+)`/;

/** The cards in a tool's `text`, as printed: "**1. 12 Example Ln, Sampleton 90000**" … "MLS `123`". */
export function cardsInText(text: string): SeenCard[] {
  const cards: SeenCard[] = [];
  for (const line of text.split("\n")) {
    const card = CARD_LINE.exec(line);
    if (card) {
      cards.push({ n: Number(card[1]), address: card[2], city: card[3], mls: "" });
      continue;
    }
    const mls = MLS.exec(line);
    const last = cards.at(-1);
    if (mls && last && !last.mls) last.mls = mls[1];
  }
  return cards;
}

/**
 * Every card number the chat has shown, from tool texts in call order: the
 * newest card for each number wins. The agent sometimes shows page 2 on its
 * own, and "the third one" still means card 3 of page 1.
 */
export function cardsSeen(texts: string[]): SeenCard[] {
  const byNumber = new Map<number, SeenCard>();
  for (const text of texts) for (const card of cardsInText(text)) byNumber.set(card.n, card);
  return [...byNumber.values()].sort((a, b) => a.n - b.n);
}

/** The message with each {{cardN.mls}} / {{cardN.address}} replaced; throws when card N wasn't shown. */
export function fillPlaceholders(message: string, cards: SeenCard[]): string {
  return message.replace(/\{\{card(\d+)\.(mls|address)\}\}/g, (_, n: string, field: "mls" | "address") => {
    const card = cards.find((c) => c.n === Number(n));
    if (!card) throw new Error(`Placeholder needs card ${n}, which no earlier turn showed.`);
    return field === "mls" ? card.mls : `${card.address}, ${card.city}`;
  });
}
