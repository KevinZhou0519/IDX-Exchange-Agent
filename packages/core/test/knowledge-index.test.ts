import { describe, expect, it } from "vitest";
import { planKnowledgeEmbedding, textHash, type KnowledgeChunk } from "../src/index.ts";

const chunk = (id: string, text: string, embed = true): KnowledgeChunk => ({
  id,
  source: embed ? "primer" : "handbook",
  title: id,
  text,
  names: [],
  embed,
});

describe("planKnowledgeEmbedding", () => {
  const chunks = [chunk("primer:1", "Alpha text"), chunk("primer:2", "Beta text"), chunk("handbook:t.c", "Secret row", false)];

  it("plans every embeddable piece and never a handbook piece", () => {
    const plan = planKnowledgeEmbedding(chunks, new Map());
    expect(plan.toEmbed).toEqual([
      { id: "primer:1", text: "Alpha text", hash: textHash("Alpha text") },
      { id: "primer:2", text: "Beta text", hash: textHash("Beta text") },
    ]);
    expect(plan).toMatchObject({ unchanged: 0, notEmbedded: 1, toRemove: [] });
  });

  it("skips unchanged pieces, re-embeds changed ones and removes ones no longer built", () => {
    const stored = new Map([
      ["primer:1", textHash("Alpha text")],
      ["primer:2", textHash("Beta text, older")],
      ["primer:9", textHash("Gone")],
    ]);
    const plan = planKnowledgeEmbedding(chunks, stored);
    expect(plan.toEmbed.map((item) => item.id)).toEqual(["primer:2"]);
    expect(plan.unchanged).toBe(1);
    expect(plan.toRemove).toEqual(["primer:9"]);
  });

  it("removes a stored vector for a piece that must not be embedded", () => {
    const plan = planKnowledgeEmbedding(chunks, new Map([["handbook:t.c", "x"]]));
    expect(plan.toRemove).toEqual(["handbook:t.c"]);
    expect(plan.toEmbed.map((item) => item.id)).not.toContain("handbook:t.c");
  });
});
