import { describe, expect, it } from "vitest";
import { checkedEmbed, geminiEmbedder, withRetry } from "../src/index.ts";

const KEY = "test-key-not-real";

type Call = { url: string; init: RequestInit };

/** A pretend fetch: records each call and answers with `reply(body)`. */
function fakeFetch(reply: (body: any) => { status?: number; json: unknown }) {
  const calls: Call[] = [];
  const fetch = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    const { status = 200, json } = reply(JSON.parse(String(init.body)));
    return new Response(JSON.stringify(json), { status, headers: { "content-type": "application/json" } });
  }) as unknown as typeof globalThis.fetch;
  return { fetch, calls };
}

const vectorsFor = (body: any, size: number) => ({
  embeddings: body.requests.map((_: unknown, i: number) => ({ values: Array.from({ length: size }, (_, j) => i + j + 1) })),
});

describe("geminiEmbedder", () => {
  it("sends one batchEmbedContents request with the task type and size at the top of each request", async () => {
    const { fetch, calls } = fakeFetch((body) => ({ json: vectorsFor(body, 4) }));
    const embedder = geminiEmbedder({ apiKey: KEY, dimensions: 4, fetch });
    await embedder.embed(["sunny kitchen", "big yard"], "document");
    await embedder.embed(["sunny"], "query");

    expect(calls).toHaveLength(2);
    expect(calls[0].url).toBe("https://generativelanguage.googleapis.com/v1beta/models/gemini-embedding-001:batchEmbedContents");
    expect(calls[0].init.method).toBe("POST");
    expect(new Headers(calls[0].init.headers).get("x-goog-api-key")).toBe(KEY);
    expect(JSON.parse(String(calls[0].init.body))).toEqual({
      requests: [
        { model: "models/gemini-embedding-001", content: { parts: [{ text: "sunny kitchen" }] }, taskType: "RETRIEVAL_DOCUMENT", outputDimensionality: 4 },
        { model: "models/gemini-embedding-001", content: { parts: [{ text: "big yard" }] }, taskType: "RETRIEVAL_DOCUMENT", outputDimensionality: 4 },
      ],
    });
    expect(JSON.parse(String(calls[1].init.body)).requests[0].taskType).toBe("RETRIEVAL_QUERY");
  });

  it("returns the vectors in order, and they pass the shared checks", async () => {
    const { fetch } = fakeFetch((body) => ({ json: vectorsFor(body, 4) }));
    const embedder = geminiEmbedder({ apiKey: KEY, dimensions: 4, fetch });
    const raw = await embedder.embed(["a", "b"], "document");
    expect(raw.map((v) => Array.from(v))).toEqual([[1, 2, 3, 4], [2, 3, 4, 5]]);
    const checked = await checkedEmbed(embedder, ["a"], "query");
    expect(Math.hypot(...checked[0])).toBeCloseTo(1, 5);
  });

  it("defaults to 768 numbers per vector and Google's 100-text batch cap", () => {
    const embedder = geminiEmbedder({ apiKey: KEY, fetch: fakeFetch(() => ({ json: {} })).fetch });
    expect(embedder).toMatchObject({ model: "gemini-embedding-001", dimensions: 768, maxInputs: 100 });
  });

  it("refuses to start without a key", () => {
    expect(() => geminiEmbedder({ apiKey: "" })).toThrow(/GEMINI_API_KEY/);
    expect(() => geminiEmbedder({ apiKey: "  " })).toThrow(/GEMINI_API_KEY/);
  });

  it("turns an HTTP error into an error with its status and Google's message, never the key", async () => {
    const { fetch } = fakeFetch(() => ({ status: 400, json: { error: { message: "at most 100 requests can be in one batch" } } }));
    const embedder = geminiEmbedder({ apiKey: KEY, dimensions: 4, fetch });
    const error = await embedder.embed(["a"], "document").catch((e) => e);
    expect(error).toBeInstanceOf(Error);
    expect(error.status).toBe(400);
    expect(error.message).toMatch(/400.*at most 100 requests/);
    expect(error.message).not.toContain(KEY);
  });

  it("is retried on a rate limit, so a full run survives a 429", async () => {
    let calls = 0;
    const { fetch } = fakeFetch((body) => (++calls === 1 ? { status: 429, json: { error: { message: "slow down" } } } : { json: vectorsFor(body, 4) }));
    const embedder = geminiEmbedder({ apiKey: KEY, dimensions: 4, fetch });
    const vectors = await withRetry(() => embedder.embed(["a"], "document"), { sleep: async () => {} });
    expect(vectors).toHaveLength(1);
    expect(calls).toBe(2);
  });

  it("fails loudly on an answer without vectors", async () => {
    for (const json of [{}, { embeddings: [{}] }, { embeddings: [{ values: ["x"] }] }]) {
      const { fetch } = fakeFetch(() => ({ json }));
      const embedder = geminiEmbedder({ apiKey: KEY, dimensions: 1, fetch });
      await expect(embedder.embed(["a"], "document")).rejects.toThrow(/gemini-embedding-001/);
    }
  });

  it("refuses more texts than one request may carry", async () => {
    const { fetch, calls } = fakeFetch((body) => ({ json: vectorsFor(body, 1) }));
    const embedder = geminiEmbedder({ apiKey: KEY, dimensions: 1, fetch });
    await expect(embedder.embed(Array.from({ length: 101 }, () => "a"), "document")).rejects.toThrow(/100/);
    expect(calls).toEqual([]);
  });
});
