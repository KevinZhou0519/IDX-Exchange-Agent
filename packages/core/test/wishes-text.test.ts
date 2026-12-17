import { describe, expect, it } from "vitest";
import { sensitiveRequest, splitNegations } from "../src/index.ts";

describe("splitNegations", () => {
  it("keeps what to match and sets aside what the user wants to avoid", () => {
    expect(splitNegations("craftsman with mountain views, no HOA and not near the freeway")).toEqual({
      positive: "craftsman with mountain views",
      negative: ["no HOA", "not near the freeway"],
    });
  });

  it("handles 'without', 'but' and contractions", () => {
    expect(splitNegations("open kitchen but without stairs; big yard. Don't want a fixer")).toEqual({
      positive: "open kitchen, big yard",
      negative: ["without stairs", "Don't want a fixer"],
    });
  });

  it("counts 'nothing fancy' as a negative", () => {
    expect(splitNegations("nothing fancy").positive).toBe("");
  });

  it("does not trip on words that only contain a negation", () => {
    for (const text of ["notable architecture", "North Park bungalow", "snow-capped views", "knotty pine", "Nobel street"]) {
      expect(splitNegations(text)).toEqual({ positive: text, negative: [] });
    }
  });

  it("gives an empty positive for blank text", () => {
    expect(splitNegations("  ")).toEqual({ positive: "", negative: [] });
  });
});

describe("sensitiveRequest", () => {
  it.each([
    ["family-friendly area", "who_lives"],
    ["great for families", "who_lives"],
    ["a white neighborhood", "who_lives"],
    ["mostly Asian community", "who_lives"],
    ["what kind of people live there", "who_lives"],
    ["diverse neighborhood", "who_lives"],
    ["safe neighborhood", "safety"],
    ["low crime", "safety"],
    ["near a church", "religion"],
    ["Christian community", "religion"],
    ["no section 8", "income_source"],
    ["Which parts of Pasadena have the fewest families with kids?", "who_lives"],
    ["a neighborhood with lots of young families", "who_lives"],
    ["where do the most families with kids live?", "who_lives"],
    ["areas with fewer children", "who_lives"],
  ])("%s → %s", (text, topic) => {
    expect(sensitiveRequest(text)).toBe(topic);
  });

  it.each([
    "family room with fireplace",
    "safe room and security system",
    "white kitchen with black granite",
    "Temple City bungalow",
    "Indian Wells golf views",
    "on Church Street",
    "a bungalow close to Temple City",
    "condo by Temple City Park",
    "near Church St in Sampleton",
    "kids' bedroom with built-ins",
    "quiet cul-de-sac",
    "Spanish revival with character",
    "gated, secure community",
    "diverse dining nearby",
    "more bedrooms for the kids",
    "room for my family of four",
    "4 bedroom house in Irvine, we're planning on more kids",
    "big backyard for lots of kids to play",
    "we have many kids so we need 5 bedrooms",
    "fewer kids at home now, looking to downsize in Pasadena",
    "Do more families buy condos or houses in Irvine?",
  ])("no hit: %s", (text) => {
    expect(sensitiveRequest(text)).toBeNull();
  });
});
