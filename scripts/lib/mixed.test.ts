import { describe, expect, it } from "vitest";
import { callLimit, missingTools, outOfOrder } from "./mixed.ts";

describe("missingTools", () => {
  it("is empty when every expected tool was called", () => {
    expect(missingTools(["update_search", "market_report"], ["update_search", "market_report"])).toEqual([]);
  });

  it("lists the expected tools that were not called, alternatives as written", () => {
    expect(missingTools(["market_report"], ["update_search|mls_semantic_search", "market_report"])).toEqual(["update_search|mls_semantic_search"]);
  });

  it("accepts any one of the alternatives", () => {
    expect(missingTools(["mls_semantic_search"], ["update_search|mls_semantic_search"])).toEqual([]);
  });
});

describe("outOfOrder", () => {
  const reply = "In short: median up, see the listings\nShowing 1–5 of 8\n1. Sample home\nThe median price was $1.";

  it("is null when every pattern is there, in order, skipping the In short line", () => {
    expect(outOfOrder(reply, ["Showing \\d", "median"])).toBeNull();
  });

  it("names the first pair out of order", () => {
    expect(outOfOrder(reply, ["median", "Showing \\d"])).toBe("/Showing \\d/ before /median/");
  });

  it("names a pattern that is missing", () => {
    expect(outOfOrder(reply, ["Showing \\d", "Source:"])).toBe("missing /Source:/");
  });

  it("ignores case", () => {
    expect(outOfOrder(reply, ["showing \\d", "MEDIAN"])).toBeNull();
  });
});

describe("callLimit", () => {
  it("keeps the base limit for single-tool turns", () => {
    expect(callLimit(0, 3)).toBe(3);
    expect(callLimit(1, 3)).toBe(3);
  });

  it("allows two calls per expected tool for mixed turns", () => {
    expect(callLimit(3, 3)).toBe(6);
  });
});
