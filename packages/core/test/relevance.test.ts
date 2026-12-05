import { describe, expect, it } from "vitest";
import { parseLabels, precisionAt, topDistinct } from "../src/index.ts";

describe("precisionAt", () => {
  it("is the share of the first k results that are relevant", () => {
    expect(precisionAt(["a", "b", "c", "d", "e", "f"], new Set(["a", "c", "f"]), 5)).toBeCloseTo(2 / 5);
  });

  it("counts missing places as misses, so a short list can't score higher", () => {
    expect(precisionAt(["a"], new Set(["a"]), 5)).toBeCloseTo(1 / 5);
    expect(precisionAt([], new Set(["a"]), 5)).toBe(0);
  });
});

describe("topDistinct", () => {
  it("keeps the first k listings, skipping a repeated description", () => {
    const text: Record<string, string> = { a: "Same words", b: "same words", c: "Other", d: "Third" };
    expect(topDistinct(["a", "b", "c", "d"], (id) => text[id], 2)).toEqual(["a", "c"]);
  });
});

describe("parseLabels", () => {
  const md = [
    "# Test set",
    "Mark each listing that fits: change [ ] to [x].",
    "",
    "## q01 · Sampleton · craftsman bungalow",
    "- [x] A1 | 3 bd | Charming craftsman",
    "- [ ] A2 | 2 bd | Modern condo",
    "- [X] A3 | 4 bd | Bungalow with built-ins",
    "",
    "## q02 · Sampleton · castle with a moat",
    "- [ ] A2 | 2 bd | Modern condo",
  ].join("\n");

  it("reads which listings were judged and which were marked relevant, per query", () => {
    const labels = parseLabels(md);
    expect([...labels.keys()]).toEqual(["q01", "q02"]);
    expect(labels.get("q01")).toEqual({ judged: new Set(["A1", "A2", "A3"]), relevant: new Set(["A1", "A3"]) });
    expect(labels.get("q02")!.relevant.size).toBe(0);
  });

  it("refuses a listing line before any query heading", () => {
    expect(() => parseLabels("- [x] A1 | stray")).toThrow(/heading/);
  });
});
