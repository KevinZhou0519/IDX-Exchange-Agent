import { describe, expect, it } from "vitest";
import { whyQuote } from "../src/why-quote.ts";

describe("whyQuote", () => {
  it("copies the part of the remarks that mentions the wish", () => {
    const remarks = "Welcome home. Enjoy the Spanish-style courtyard with a fountain. Updated kitchen with new counters.";
    expect(whyQuote(remarks, "Spanish style home with a courtyard")).toBe("Enjoy the Spanish-style courtyard with a fountain");
  });

  it("picks the sentence that mentions the most of the wish", () => {
    const remarks = "A sunny courtyard off the den. Classic Spanish revival home with a tiled courtyard and arches.";
    expect(whyQuote(remarks, "Spanish home with a courtyard")).toBe("Classic Spanish revival home with a tiled courtyard and arches");
  });

  it("returns nothing when the remarks never mention the wish", () => {
    expect(whyQuote("Bright kitchen and a large backyard.", "Spanish style home with a courtyard")).toBeUndefined();
  });

  it("matches singular and plural", () => {
    expect(whyQuote("Sparkling pool and spa in back.", "homes with pools")).toBe("Sparkling pool and spa in back");
  });

  it("never quotes a sentence about schools, families or worship", () => {
    const remarks = "Courtyard home near top-rated schools. Private courtyard with a fountain.";
    expect(whyQuote(remarks, "courtyard")).toBe("Private courtyard with a fountain");
    expect(whyQuote("Great for families, with a big courtyard.", "courtyard")).toBeUndefined();
  });

  it("shortens a long sentence around the matching words", () => {
    const remarks =
      "Step inside this lovingly kept home where you will find original details throughout and a quiet Spanish courtyard that opens to the garden and the long gated driveway beyond.";
    const quote = whyQuote(remarks, "Spanish courtyard")!;
    expect(quote).toContain("Spanish courtyard");
    expect(quote.split(/\s+/).length).toBeLessThanOrEqual(16);
    expect(quote.startsWith("…")).toBe(true);
  });

  it("splits sentences that run together and swaps double quotes", () => {
    const remarks = 'Nice yard.The "casita" has a courtyard view.';
    expect(whyQuote(remarks, "courtyard")).toBe("The 'casita' has a courtyard view");
  });
});
