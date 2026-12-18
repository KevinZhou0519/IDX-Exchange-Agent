import { describe, expect, it } from "vitest";
import { cardsInText, cardsSeen, fillPlaceholders } from "./placeholders.ts";

// Made-up cards in the format the tools print (lines indented with no-break spaces).
const pad = "\u00a0\u00a0\u00a0";
const page = [
  "Showing 1–2 of 2",
  "",
  "**1. 12 Example Ln, Sampleton 90000**",
  `${pad}Price: $1,000,000`,
  `${pad}Basics: 3 bd · 2 ba · 1,500 sq ft`,
  `${pad}Details: Built 1950 · No HOA`,
  `${pad}Listing: 5 days on market · 10 photos · MLS \`900000001\``,
  "",
  "**2. 40 Oak St Unit 3, North Sampleton 90001**",
  `${pad}Price: $900,000`,
  `${pad}Listing: 5 days on market · 10 photos · MLS \`900000002\``,
  `${pad}Similar because: same city`,
].join("\n");

describe("cardsInText", () => {
  it("reads each card's number, street, city and MLS#", () => {
    expect(cardsInText(page)).toEqual([
      { n: 1, address: "12 Example Ln", city: "Sampleton", mls: "900000001" },
      { n: 2, address: "40 Oak St Unit 3", city: "North Sampleton", mls: "900000002" },
    ]);
  });
});

describe("fillPlaceholders", () => {
  const cards = cardsInText(page);

  it("fills a card's MLS# and its address with the city", () => {
    expect(fillPlaceholders("Anything like MLS# {{card2.mls}}?", cards)).toBe("Anything like MLS# 900000002?");
    expect(fillPlaceholders("homes like {{card1.address}}", cards)).toBe("homes like 12 Example Ln, Sampleton");
  });

  it("leaves a message without placeholders alone", () => {
    expect(fillPlaceholders("more like the second one", cards)).toBe("more like the second one");
  });

  it("fails loudly when the card was never shown", () => {
    expect(() => fillPlaceholders("like {{card5.mls}}", cards)).toThrow(/card 5/);
  });
});

describe("cardsSeen", () => {
  const page1 = "**1. 12 Example Ln, Sampleton 90000**\n   Listing: MLS `111`\n**2. 14 Example Ln, Sampleton 90000**\n   Listing: MLS `222`";
  const page2 = "**6. 30 Sample Ave, Sampleton 90000**\n   Listing: MLS `666`";
  const newSearch = "**1. 9 Other Rd, Exampleville 90001**\n   Listing: MLS `999`";

  it("keeps earlier page numbers when a later page is shown", () => {
    const cards = cardsSeen([page1, page2]);
    expect(cards.map((c) => c.n)).toEqual([1, 2, 6]);
    expect(fillPlaceholders("like {{card2.mls}}", cards)).toBe("like 222");
  });

  it("uses the newest card for a number shown again", () => {
    expect(cardsSeen([page1, page2, newSearch]).find((c) => c.n === 1)?.mls).toBe("999");
  });

  it("is empty when nothing showed cards", () => {
    expect(cardsSeen(["no cards here"])).toEqual([]);
  });
});
