import { describe, expect, it } from "vitest";
import { cardProblems, formatProblems } from "./whatsapp-format.ts";

// Made-up cards in the format the tools print (lines indented with no-break spaces).
const pad = "   ";
const tool = [
  "Showing 1–2 of 2",
  "",
  "**1. 12 Example Ln, Sampleton 90000**",
  `${pad}Price: $1,000,000`,
  `${pad}Basics: 3 bd · 2 ba · 1,500 sq ft`,
  `${pad}Listing: 5 days on market · MLS \`900000001\``,
  "",
  "**2. 40 Oak St, Sampleton 90000**",
  `${pad}Price: $900,000`,
  `${pad}Listing: 5 days on market · MLS \`900000002\``,
].join("\n");

describe("cardProblems", () => {
  it("accepts cards sent as written, even with plain spaces for the indent", () => {
    const reply = `In short: 2 homes match.\n\n${tool.replaceAll(pad, "   ")}\n\nWant to see more?`;
    expect(cardProblems(reply, [tool])).toEqual([]);
  });

  it("allows one why sentence under the address and lines after the card", () => {
    const reply = tool.replace("90000**\n", '90000**\nThis home in Sampleton has "a porch".\n') + '\n   "a porch with a view"';
    expect(cardProblems(reply, [tool])).toEqual([]);
  });

  it("flags a card turned into a bullet or with lines merged", () => {
    const reply = "- **12 Example Ln, Sampleton 90000**\n  $1,000,000 · 3 bd · 2 ba · 1,500 sq ft\n\n" + tool.split("\n\n")[2];
    expect(cardProblems(reply, [tool])).toEqual(["card 1 (12 Example Ln) was rewritten"]);
  });

  it("flags a changed or dropped line", () => {
    const reply = tool.replace(`${pad}Basics: 3 bd · 2 ba · 1,500 sq ft\n`, "");
    expect(cardProblems(reply, [tool])).toEqual(['card 1: expected "Basics: 3 bd · 2 ba · 1,500 sq ft", got "Listing: 5 days on market · MLS `900000001`"']);
  });

  it("checks only the last tool text with cards: earlier ones were looked up, not meant to be sent", () => {
    const lookedUp = "**1. 9 Other Rd, Exampleville 90001**\n   Price: $1\n\n**2. 40 Oak St, Sampleton 90000**\n   Price: $2";
    const reply = `Homes like 9 Other Rd:\n\n${tool}`;
    expect(cardProblems(reply, [lookedUp, tool, "Recently sold: 3 sales"])).toEqual([]);
  });

  it("doesn't ask for cards the reply rightly leaves out", () => {
    expect(cardProblems("Price check: asking $600/sq ft …", [tool])).toEqual([]);
  });
});

describe("formatProblems", () => {
  it("flags Markdown tables and headings, which WhatsApp can't show", () => {
    expect(formatProblems("## Results\n| City | Price |\n|---|---|\n| A | 1 |")).toEqual(["a heading", "a table"]);
  });

  it("accepts bold, bullets and numbered lines", () => {
    expect(formatProblems("**1. 12 Example Ln**\n• one\n- two\nPrice: $1 | $2")).toEqual([]);
  });
});
