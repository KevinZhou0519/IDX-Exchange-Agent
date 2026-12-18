import { describe, expect, it } from "vitest";
import {
  batchTexts,
  checkedEmbed,
  estimateTokens,
  fakeEmbedder,
  normalize,
  withRetry,
  type Embedder,
} from "../src/index.ts";

const dot = (a: Float32Array, b: Float32Array) => a.reduce((sum, x, i) => sum + x * b[i], 0);
const length = (v: Float32Array) => Math.sqrt(dot(v, v));

/** An embedder whose answer we control, to test the checks around it. */
function stub(answer: (texts: string[]) => Float32Array[], dimensions = 3): Embedder {
  return { model: "stub", dimensions, maxInputs: 10, maxTokens: 1000, embed: async (texts) => answer(texts) };
}

describe("batchTexts", () => {
  it("keeps order and respects both the input and token caps", () => {
    const texts = ["aaaa", "bbbb", "cccc", "dddd", "eeee"]; // 1 token each
    expect(batchTexts(texts, 2, 100)).toEqual([["aaaa", "bbbb"], ["cccc", "dddd"], ["eeee"]]);
    expect(batchTexts(texts, 10, 3)).toEqual([["aaaa", "bbbb", "cccc"], ["dddd", "eeee"]]);
  });

  it("refuses a single text over the token cap", () => {
    expect(() => batchTexts(["x".repeat(400)], 10, 50)).toThrow(/too long/);
  });

  it("estimates about four characters per token", () => {
    expect(estimateTokens("12345678")).toBe(2);
    expect(estimateTokens("123456789")).toBe(3);
  });
});

describe("normalize", () => {
  it("scales to unit length", () => {
    expect(length(normalize(Float32Array.from([3, 4])))).toBeCloseTo(1, 6);
  });

  it("refuses zero and non-finite vectors", () => {
    expect(() => normalize(Float32Array.from([0, 0]))).toThrow();
    expect(() => normalize(Float32Array.from([1, Number.NaN]))).toThrow();
  });
});

describe("checkedEmbed", () => {
  const ok = stub((texts) => texts.map(() => Float32Array.from([1, 2, 2])));

  it("returns normalized vectors, one per text", async () => {
    const vectors = await checkedEmbed(ok, ["a", "b"], "document");
    expect(vectors).toHaveLength(2);
    expect(length(vectors[0])).toBeCloseTo(1, 6);
  });

  it("never sends blank text", async () => {
    await expect(checkedEmbed(ok, ["a", "  "], "document")).rejects.toThrow(/blank/);
  });

  it("fails loudly on a wrong count, size or value", async () => {
    await expect(checkedEmbed(stub(() => [Float32Array.from([1, 2, 2])]), ["a", "b"], "query")).rejects.toThrow(/1 vectors for 2/);
    await expect(checkedEmbed(stub((t) => t.map(() => Float32Array.from([1, 2]))), ["a"], "query")).rejects.toThrow(/size 2/);
    await expect(checkedEmbed(stub((t) => t.map(() => Float32Array.from([1, Number.NaN, 2]))), ["a"], "query")).rejects.toThrow();
  });
});

describe("withRetry", () => {
  const httpError = (status: number) => Object.assign(new Error(`HTTP ${status}`), { status });
  const noSleep = async () => {};

  it("retries rate limits and server errors, then succeeds", async () => {
    const failures = [httpError(429), httpError(503)];
    let calls = 0;
    const result = await withRetry(async () => {
      calls++;
      const failure = failures.shift();
      if (failure) throw failure;
      return "done";
    }, { sleep: noSleep });
    expect(result).toBe("done");
    expect(calls).toBe(3);
  });

  it("does not retry a request error", async () => {
    let calls = 0;
    await expect(withRetry(async () => { calls++; throw httpError(400); }, { sleep: noSleep })).rejects.toThrow(/400/);
    expect(calls).toBe(1);
  });

  it("gives up after the last retry, waiting longer each time", async () => {
    const waits: number[] = [];
    await expect(
      withRetry(async () => { throw httpError(429); }, { retries: 3, baseMs: 10, sleep: async (ms) => { waits.push(ms); } }),
    ).rejects.toThrow(/429/);
    expect(waits).toEqual([10, 20, 40]);
  });
});

describe("fakeEmbedder", () => {
  it("is deterministic and puts texts that share words closer together", async () => {
    const fake = fakeEmbedder();
    const [query, craftsman, condo] = await checkedEmbed(
      fake,
      ["charming craftsman home", "craftsman bungalow with charm", "modern glass condo tower"],
      "document",
    );
    expect(dot(query, craftsman)).toBeGreaterThan(dot(query, condo));
    const [again] = await checkedEmbed(fake, ["charming craftsman home"], "query");
    expect(Array.from(again)).toEqual(Array.from(query));
  });
});
