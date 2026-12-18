// Every embedding provider sits behind one interface. The checks here run
// whatever the provider is, so a bad answer fails loudly instead of being
// stored as a wrong vector.
import { createHash } from "node:crypto";

/** Some providers embed a search query differently from a document being searched. */
export type EmbedKind = "document" | "query";

export type Embedder = {
  model: string;
  dimensions: number;
  /** Most texts in one request. */
  maxInputs: number;
  /** Most estimated tokens in one request. */
  maxTokens: number;
  embed(texts: string[], kind: EmbedKind): Promise<Float32Array[]>;
};

/** A rough count for batching and cost estimates (English text is about 4 characters per token). */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

/** Splits texts into requests that stay within both caps, keeping their order. */
export function batchTexts(texts: string[], maxInputs: number, maxTokens: number): string[][] {
  const batches: string[][] = [];
  let current: string[] = [];
  let tokens = 0;
  for (const text of texts) {
    const size = estimateTokens(text);
    if (size > maxTokens) throw new Error(`A text is too long to embed (about ${size} tokens; the limit is ${maxTokens}).`);
    if (current.length && (current.length === maxInputs || tokens + size > maxTokens)) {
      batches.push(current);
      current = [];
      tokens = 0;
    }
    current.push(text);
    tokens += size;
  }
  if (current.length) batches.push(current);
  return batches;
}

export function normalize(vector: Float32Array): Float32Array {
  let sum = 0;
  for (const x of vector) sum += x * x;
  const norm = Math.sqrt(sum);
  if (!Number.isFinite(norm) || norm === 0) throw new Error("Cannot normalize a zero or non-finite vector.");
  return vector.map((x) => x / norm);
}

/** Embeds and checks the answer: one finite vector of the right size per text, normalized. */
export async function checkedEmbed(embedder: Embedder, texts: string[], kind: EmbedKind): Promise<Float32Array[]> {
  if (texts.some((text) => !text.trim())) throw new Error("Refusing to embed blank text.");
  const vectors = await embedder.embed(texts, kind);
  if (vectors.length !== texts.length) {
    throw new Error(`${embedder.model} returned ${vectors.length} vectors for ${texts.length} texts.`);
  }
  return vectors.map((vector) => {
    if (vector.length !== embedder.dimensions) {
      throw new Error(`${embedder.model} returned a vector of size ${vector.length}, expected ${embedder.dimensions}.`);
    }
    return normalize(vector);
  });
}

const sleepFor = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Retries rate limits (429) and server errors (5xx), waiting twice as long each time. */
export async function withRetry<T>(
  fn: () => Promise<T>,
  { retries = 5, baseMs = 1000, sleep = sleepFor }: { retries?: number; baseMs?: number; sleep?: (ms: number) => Promise<void> } = {},
): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn();
    } catch (error) {
      const status = (error as { status?: unknown }).status;
      const retryable = typeof status === "number" && (status === 429 || status >= 500);
      if (!retryable || attempt >= retries) throw error;
      await sleep(baseMs * 2 ** attempt);
    }
  }
}

/**
 * For tests and dry runs: no network, same text → same vector, and texts that
 * share words point the same way. Its matches mean nothing about quality.
 */
export function fakeEmbedder(dimensions = 64): Embedder {
  const vectorOf = (text: string) => {
    const vector = new Float32Array(dimensions);
    for (const word of text.toLowerCase().match(/[a-z0-9]+/g) ?? []) {
      const digest = createHash("sha256").update(word).digest();
      vector[digest.readUInt32BE(0) % dimensions] += digest[4] & 1 ? 1 : -1;
    }
    // Text with no words still needs a direction so it can be normalized.
    if (vector.every((x) => x === 0)) vector[0] = 1;
    return vector;
  };
  return {
    model: "fake-hash-v1",
    dimensions,
    maxInputs: 100,
    maxTokens: 100_000,
    embed: async (texts) => texts.map(vectorOf),
  };
}
