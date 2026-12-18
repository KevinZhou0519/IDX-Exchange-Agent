// Google's gemini-embedding-001 through its REST API, behind the shared
// Embedder interface. Request shape checked against the live API on
// 2026-12-04: taskType and outputDimensionality sit at the top of each
// request (a nested embedContentConfig is silently ignored), and one call
// takes at most 100 texts. Vectors smaller than 3072 come back unnormalized;
// checkedEmbed normalizes them.
import type { EmbedKind, Embedder } from "./embedder.ts";

const MODEL = "gemini-embedding-001";
const URL = `https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:batchEmbedContents`;
const MAX_INPUTS = 100;
const TASK: Record<EmbedKind, string> = { document: "RETRIEVAL_DOCUMENT", query: "RETRIEVAL_QUERY" };

export type GeminiOptions = {
  apiKey: string | undefined;
  /** 768, 1536 or 3072 are Google's recommended sizes. */
  dimensions?: number;
  fetch?: typeof globalThis.fetch;
};

/** An HTTP failure; `status` lets withRetry tell a rate limit from a bad request. */
class GeminiError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

export function geminiEmbedder({ apiKey, dimensions = 768, fetch = globalThis.fetch }: GeminiOptions): Embedder {
  if (!apiKey?.trim()) throw new Error("GEMINI_API_KEY is not set in this shell (the OpenClaw gateway reads it from ~/.openclaw/.env).");
  return {
    model: MODEL,
    dimensions,
    maxInputs: MAX_INPUTS,
    // Google caps each text at 2,048 tokens; our texts are cut well below that.
    maxTokens: 150_000,
    async embed(texts, kind) {
      if (texts.length > MAX_INPUTS) throw new Error(`${MODEL} takes at most ${MAX_INPUTS} texts per request, got ${texts.length}.`);
      const response = await fetch(URL, {
        method: "POST",
        headers: { "content-type": "application/json", "x-goog-api-key": apiKey },
        body: JSON.stringify({
          requests: texts.map((text) => ({
            model: `models/${MODEL}`,
            content: { parts: [{ text }] },
            taskType: TASK[kind],
            outputDimensionality: dimensions,
          })),
        }),
      });
      const body = (await response.json().catch(() => null)) as { error?: { message?: string }; embeddings?: { values?: unknown }[] } | null;
      if (!response.ok) {
        throw new GeminiError(`${MODEL} request failed with HTTP ${response.status}: ${body?.error?.message ?? "no message"}`, response.status);
      }
      const embeddings = body?.embeddings;
      if (!Array.isArray(embeddings)) throw new Error(`${MODEL} answered without an embeddings list.`);
      return embeddings.map(({ values }) => {
        if (!Array.isArray(values) || !values.every((x) => typeof x === "number")) {
          throw new Error(`${MODEL} answered with an embedding that is not a list of numbers.`);
        }
        return Float32Array.from(values);
      });
    },
  };
}
