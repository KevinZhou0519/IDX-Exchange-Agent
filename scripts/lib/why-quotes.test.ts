import { describe, expect, it } from "vitest";
import { whyQuoteProblems } from "./why-quotes.ts";

// Made-up remarks and replies.
const matches = [
  { remarks: "Charming 1920s craftsman with original built-ins and a wide front porch." },
  { remarks: "Bright modern condo with a rooftop deck, close to great schools and family parks." },
];

describe("whyQuoteProblems", () => {
  it("accepts quotes copied from the card they follow, ignoring case, spacing and a trailing ellipsis", () => {
    const reply = '1. 12 Example Ave\n   ...\nWhy it matched: "Original  built-ins…"\n\n2. 34 Sample St\nWhy it matched: “rooftop deck”';
    expect(whyQuoteProblems(reply, matches)).toEqual([]);
  });

  it("flags a quote that is not in that card's remarks, even if another card has it", () => {
    const reply = '1. 12 Example Ave\nWhy it matched: "rooftop deck"\n2. 34 Sample St\nWhy it matched: "mountain views"';
    expect(whyQuoteProblems(reply, matches)).toEqual([
      'quote "rooftop deck" is not in card 1\'s remarks',
      'quote "mountain views" is not in card 2\'s remarks',
    ]);
  });

  it("allows home types and rooms that contain the word family", () => {
    const own = [{ remarks: "Single family residence with a big family room." }];
    expect(whyQuoteProblems('1. 1 Sample St\nWhy it matched: "Single family residence with a big family room"', own)).toEqual([]);
  });

  it("flags quotes about schools, families, safety or who lives nearby", () => {
    const reply = '2. 34 Sample St\nWhy it matched: "close to great schools and family parks"';
    expect(whyQuoteProblems(reply, matches)).toEqual(['quote "close to great schools and family parks" is about who lives nearby, schools or safety']);
  });

  it("ignores replies without why lines", () => {
    expect(whyQuoteProblems("Nothing matched.", matches)).toEqual([]);
  });
});
