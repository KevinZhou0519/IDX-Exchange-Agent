import { describe, expect, it } from "vitest";
import { cleanPdfText } from "../src/index.ts";

// Made-up text shaped like the real sources; never the documents themselves.

describe("cleanPdfText", () => {
  const furniture = [/^Sample Guide \| page \d+ of \d+$/, /^Confidential$/];

  it("turns tabs and runs of spaces into one space and trims each line", () => {
    expect(cleanPdfText("Days\ton\t\tMarket   is  \nhow long ", furniture)).toBe("Days on Market is\nhow long");
  });

  it("drops form feeds and the page headers and footers it is given", () => {
    const text = "first page text\nSample Guide | page 1 of 9\n\f\nConfidential\nsecond page text";
    expect(cleanPdfText(text, furniture)).toBe("first page text\nsecond page text");
  });

  it("collapses runs of blank lines into one and trims the ends", () => {
    expect(cleanPdfText("\n\none\n\n\n\ntwo\n\n", furniture)).toBe("one\n\ntwo");
  });

  it("keeps lines that only resemble furniture", () => {
    expect(cleanPdfText("Confidential details follow", furniture)).toBe("Confidential details follow");
  });
});
