import { describe, expect, it } from "vitest";
import { cardsInText, fillPlaceholders } from "./placeholders.ts";

// Made-up cards in the format the tools print.
const page = [
  "Showing 1–2 of 2",
  "",
  "1. 12 Example Ln, Sampleton 90000",
  "   $1,000,000",
  "   3 bd / 2 ba · 1,500 sq ft · built 1950",
  "   No HOA listed",
  "   10 photos · 5 days on market · MLS# 900000001",
  "",
  "2. 40 Oak St Unit 3, North Sampleton 90001",
  "   $900,000",
  "   10 photos · 5 days on market · MLS# 900000002",
  "   Similar because: same city",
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
