import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createVectorStore, normalize } from "../src/index.ts";

const tempFile = () => join(mkdtempSync(join(tmpdir(), "idx-vectors-")), "nested", "embeddings.sqlite");
const vec = (...xs: number[]) => normalize(Float32Array.from(xs));

describe("vector store", () => {
  it("keeps knowledge vectors in their own table of the same file", () => {
    const path = tempFile();
    const listings = createVectorStore(path, "m1", 3);
    const knowledge = createVectorStore(path, "m1", 3, "knowledge_embeddings");
    listings.put([{ id: "L1", hash: "h1", vector: vec(1, 0, 0) }]);
    knowledge.put([{ id: "primer:8", hash: "h2", vector: vec(0, 1, 0) }]);
    expect(listings.load().ids).toEqual(["L1"]);
    expect(knowledge.load().ids).toEqual(["primer:8"]);
    knowledge.remove(["L1"]);
    expect(listings.hashes()).toEqual(new Map([["L1", "h1"]]));
    listings.close();
    knowledge.close();
  });

  it("round-trips vectors exactly", () => {
    const store = createVectorStore(tempFile(), "m1", 3);
    const a = vec(1, 2, 3);
    const b = vec(-1, 0.5, 9);
    store.put([{ id: "A", hash: "ha", vector: a }, { id: "B", hash: "hb", vector: b }]);
    const { ids, matrix } = store.load();
    expect(ids).toEqual(["A", "B"]);
    expect(Array.from(matrix.subarray(0, 3))).toEqual(Array.from(a));
    expect(Array.from(matrix.subarray(3, 6))).toEqual(Array.from(b));
    expect(store.hashes()).toEqual(new Map([["A", "ha"], ["B", "hb"]]));
    store.close();
  });

  it("replaces a listing's vector when it is embedded again", () => {
    const store = createVectorStore(tempFile(), "m1", 3);
    store.put([{ id: "A", hash: "old", vector: vec(1, 0, 0) }]);
    store.put([{ id: "A", hash: "new", vector: vec(0, 1, 0) }]);
    expect(store.hashes()).toEqual(new Map([["A", "new"]]));
    expect(Array.from(store.load().matrix)).toEqual([0, 1, 0]);
  });

  it("never mixes vectors from another model or size", () => {
    const path = tempFile();
    const old = createVectorStore(path, "m1", 3);
    old.put([{ id: "A", hash: "ha", vector: vec(1, 0, 0) }]);
    old.close();
    for (const [model, size] of [["m2", 3], ["m1", 2]] as const) {
      const other = createVectorStore(path, model, size);
      expect(other.hashes().size).toBe(0);
      expect(other.load().ids).toEqual([]);
      other.close();
    }
  });

  it("removes listings", () => {
    const store = createVectorStore(tempFile(), "m1", 3);
    store.put([{ id: "A", hash: "ha", vector: vec(1, 0, 0) }, { id: "B", hash: "hb", vector: vec(0, 1, 0) }]);
    store.remove(["A"]);
    expect(store.load().ids).toEqual(["B"]);
  });

  it("stores nothing from a call with a wrong-sized vector", () => {
    const store = createVectorStore(tempFile(), "m1", 3);
    expect(() =>
      store.put([{ id: "A", hash: "ha", vector: vec(1, 0, 0) }, { id: "B", hash: "hb", vector: vec(1, 0) }]),
    ).toThrow(/size/);
    expect(store.hashes().size).toBe(0);
  });
});
