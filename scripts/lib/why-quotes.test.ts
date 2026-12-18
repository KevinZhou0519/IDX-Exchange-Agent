import { describe, expect, it } from "vitest";
import { whyQuoteProblems } from "./why-quotes.ts";

// Made-up remarks and replies, in the card format the tools print.
const matches = [
  { remarks: "Charming 1920s craftsman with original built-ins and a wide front porch." },
  { remarks: "Bright modern condo with a rooftop deck, close to great schools and family parks." },
];

describe("whyQuoteProblems", () => {
  it("accepts a sentence right under the address quoting that card's remarks, ignoring case, spacing and a trailing ellipsis", () => {
    const reply = [
      "**1. 12 Example Ave, Sampleton 90000**",
      '   This home in Sampleton has "Original  built-ins…"',
      "   Price: $900,000",
      "",
      "**2. 34 Sample St, Sampleton 90000**",
      "This home in Sampleton has a “rooftop deck”.",
      "   Price: $800,000",
    ].join("\n");
    expect(whyQuoteProblems(reply, matches)).toEqual([]);
  });

  it("flags a quote that is not in that card's remarks, even if another card has it", () => {
    const reply = '**1. 12 Example Ave**\nThis home in Sampleton has a "rooftop deck".\n**2. 34 Sample St**\nThis home in Sampleton has "mountain views".';
    expect(whyQuoteProblems(reply, matches)).toEqual([
      'quote "rooftop deck" is not in card 1\'s remarks',
      'quote "mountain views" is not in card 2\'s remarks',
    ]);
  });

  it("flags a why sentence that is not right under the card's address", () => {
    const reply = '**1. 12 Example Ave**\n   Price: $900,000\nThis home in Sampleton has "original built-ins".';
    expect(whyQuoteProblems(reply, matches)).toEqual(["card 1's why sentence is not right under its address"]);
  });

  it("flags a why sentence that adds words of its own after the quote", () => {
    const reply = '**1. 12 Example Ave**\nThis home in Sampleton has "original built-ins" and a brand-new roof.';
    expect(whyQuoteProblems(reply, matches)).toEqual(["card 1's why sentence adds words after the quote"]);
  });

  it("still checks the older Why it matched line", () => {
    expect(whyQuoteProblems('**1. 12 Example Ave**\nWhy it matched: "mountain views"', matches)).toEqual(['quote "mountain views" is not in card 1\'s remarks']);
  });

  it("allows home types and rooms that contain the word family", () => {
    const own = [{ remarks: "Single family residence with a big family room." }];
    expect(whyQuoteProblems('**1. 1 Sample St**\nThis home in Sampleton is a "Single family residence with a big family room".', own)).toEqual([]);
  });

  it("flags quotes about schools, families, safety or who lives nearby", () => {
    const reply = '**2. 34 Sample St**\nThis home in Sampleton is "close to great schools and family parks".';
    expect(whyQuoteProblems(reply, matches)).toEqual(['quote "close to great schools and family parks" is about who lives nearby, schools or safety']);
  });

  it("ignores replies without why lines", () => {
    expect(whyQuoteProblems("Nothing matched.", matches)).toEqual([]);
  });
});
