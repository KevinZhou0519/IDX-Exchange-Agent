import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createVectorStore, fuseRankings, indexFromStore, normalize, rankByVector, vectorOf, type VectorIndex } from "../src/index.ts";

const vec = (...xs: number[]) => normalize(Float32Array.from(xs));

function index(entries: [string, Float32Array][]): VectorIndex {
  const matrix = new Float32Array(entries.length * 2);
  entries.forEach(([, v], i) => matrix.set(v, i * 2));
  return { ids: entries.map(([id]) => id), matrix, dimensions: 2, model: "m" };
}

const idx = index([
  ["far", vec(-1, 0)],
  ["close", vec(1, 0.1)],
  ["middle", vec(1, 1)],
  ["exact", vec(1, 0)],
]);

describe("rankByVector", () => {
  it("ranks every listing best first, with scores", () => {
    const ranked = rankByVector(idx, vec(1, 0), null, 10);
    expect(ranked.map((r) => r.id)).toEqual(["exact", "close", "middle", "far"]);
    expect(ranked[0].score).toBeCloseTo(1, 6);
    expect(ranked[3].score).toBeCloseTo(-1, 6);
  });

  it("only ranks candidates, and stops at the limit", () => {
    expect(rankByVector(idx, vec(1, 0), new Set(["far", "middle", "unknown"]), 10).map((r) => r.id)).toEqual(["middle", "far"]);
    expect(rankByVector(idx, vec(1, 0), null, 2).map((r) => r.id)).toEqual(["exact", "close"]);
  });

  it("breaks ties by id, so results are stable", () => {
    const tied = index([["b", vec(1, 0)], ["a", vec(1, 0)]]);
    expect(rankByVector(tied, vec(1, 0), null, 10).map((r) => r.id)).toEqual(["a", "b"]);
  });

  it("refuses a query of the wrong size", () => {
    expect(() => rankByVector(idx, vec(1, 0, 0), null, 5)).toThrow(/size/);
  });
});

describe("fuseRankings", () => {
  it("rewards listings that rank well in both lists", () => {
    // c: 1/63 + 1/61 ≈ 0.032266 edges out b: 2/62 ≈ 0.032258; each beats a single-list hit.
    expect(fuseRankings([["a", "b", "c"], ["c", "b", "d"]])).toEqual(["c", "b", "a", "d"]);
  });

  it("handles an empty list", () => {
    expect(fuseRankings([["a", "b"], []])).toEqual(["a", "b"]);
  });
});

describe("indexFromStore", () => {
  it("loads the store's vectors for its model", () => {
    const store = createVectorStore(join(mkdtempSync(join(tmpdir(), "idx-rank-")), "e.sqlite"), "m", 2);
    store.put([{ id: "A", hash: "h", vector: vec(1, 0) }]);
    expect(indexFromStore(store, "m", 2)).toMatchObject({ ids: ["A"], dimensions: 2, model: "m" });
  });
});

describe("vectorOf", () => {
  it("returns one listing's vector, or null when it has none", () => {
    const index: VectorIndex = { ids: ["a", "b"], matrix: new Float32Array([1, 0, 0, 1]), dimensions: 2, model: "fake" };
    expect([...vectorOf(index, "b")!]).toEqual([0, 1]);
    expect(vectorOf(index, "missing")).toBeNull();
  });
});
