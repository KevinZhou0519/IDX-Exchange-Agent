import { describe, expect, it } from "vitest";
import { scoreRetrieval } from "../src/index.ts";

describe("scoreRetrieval", () => {
  const cases = [
    { id: "q1", expected: ["a"], got: ["a", "b"] },
    { id: "q2", expected: ["x", "c"], got: ["b", "c"] },
    { id: "q3", expected: ["d"], got: ["a", "b", "c", "d", "e"] },
    { id: "q4", expected: ["z"], got: [] },
  ];

  it("counts a question as found when any expected piece is in the top k", () => {
    expect(scoreRetrieval(cases, 4)).toEqual({ hits: 3, total: 4, rate: 0.75, misses: ["q4"] });
  });

  it("only looks at the first k results", () => {
    expect(scoreRetrieval(cases, 1)).toEqual({ hits: 1, total: 4, rate: 0.25, misses: ["q2", "q3", "q4"] });
  });

  it("scores nothing as zero, not as an error", () => {
    expect(scoreRetrieval([], 4)).toEqual({ hits: 0, total: 0, rate: 0, misses: [] });
  });
});
