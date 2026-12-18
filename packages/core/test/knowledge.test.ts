import { describe, expect, it } from "vitest";
import { NOT_COVERED, NO_HEADINGS, buildKnowledgeBase, fakeEmbedder, knowledgeAnswer, type Embedder, type KnowledgeChunk, type KnowledgeSource, type VectorIndex } from "../src/index.ts";

const chunk = (id: string, source: KnowledgeSource, text: string, names: string[] = []): KnowledgeChunk => ({
  id,
  source,
  title: text.split("\n")[0],
  text,
  names,
  embed: source !== "handbook",
});

const CHUNKS = [
  chunk("primer:8", "primer", "Primer §8 Days on Market (DOM)\nDOM counts the days a home was listed.", ["dom"]),
  chunk("primer:2", "primer", "Primer §2 Escrow\nEscrow holds the money until the deal closes."),
  chunk("handbook:homes.Q_Rooms2", "handbook", "Handbook: homes.Q_Rooms2\nhomes.Q_Rooms2 (INT): Bedrooms total", ["q_rooms2", "homes.q_rooms2"]),
  chunk("trestle:SoldAmount", "trestle", "Trestle field SoldAmount\nSoldAmount (Decimal 14.2): The amount the buyer paid.", ["soldamount"]),
  chunk("schema:homes", "schema", "Schema of homes (from the database)\nhomes has 3 columns: Q_Rooms2 (int), Q_Mystery7 (varchar), SoldAmount (double).", ["homes"]),
];

const deps = (embedder: Embedder = fakeEmbedder(8)) => ({ knowledge: () => buildKnowledgeBase(CHUNKS, null), embedder });

describe("knowledgeAnswer", () => {
  it("returns the best pieces, numbered and labelled with their source", async () => {
    const result = await knowledgeAnswer(deps(), { question: "What does DOM mean?" });
    expect(result.outcome).toBe("ok");
    expect(result.pieces[0]).toEqual({
      n: 1,
      id: "primer:8",
      source: "Real Estate Data Analyst Primer",
      title: "Primer §8 Days on Market (DOM)",
      cite: "Real Estate Data Analyst Primer, §8 Days on Market (DOM)",
      text: CHUNKS[0].text,
    });
    expect(result.pieces.length).toBeLessThanOrEqual(4);
    expect(result.undefinedFields).toEqual([]);
    expect(result.instruction).toMatch(/only.*pieces/i);
    expect(result.instruction).toMatch(/source/i);
  });

  it("labels handbook, Trestle and schema pieces", async () => {
    const result = await knowledgeAnswer(deps(), { question: "What are Q_Rooms2 and SoldAmount in homes?" });
    expect(result.pieces.map((p) => p.source)).toEqual(
      expect.arrayContaining(["IDX Exchange handbook field table", "Trestle (RESO) field definitions", "database schema"]),
    );
  });

  it("cites each piece without repeating the document's name", async () => {
    const result = await knowledgeAnswer(deps(), { question: "What are Q_Rooms2 and SoldAmount in homes?" });
    expect(Object.fromEntries(result.pieces.map((p) => [p.id, p.cite]))).toMatchObject({
      "handbook:homes.Q_Rooms2": "IDX Exchange handbook field table, homes.Q_Rooms2",
      "trestle:SoldAmount": "Trestle (RESO) field definitions, SoldAmount",
      "schema:homes": "database schema, homes",
    });
    expect(result.instruction).toMatch(/`cite`/);
  });

  it("tells the agent the pieces are all there is, so it doesn't search again or answer from memory", async () => {
    const result = await knowledgeAnswer(deps(), { question: "What does DOM mean?" });
    expect(result.instruction).toMatch(/searching again .* will not find more/i);
    expect(result.instruction).toMatch(/even if you know/i);
    expect(result.instruction).toMatch(/other parts of the user's message.*one "In short:" line first/i);
    expect(result.instruction).toContain(NO_HEADINGS);
  });

  it("names a column that exists but that no document defines", async () => {
    const result = await knowledgeAnswer(deps(), { question: "What does q_mystery7 mean? And Q_Mystery7?" });
    expect(result.undefinedFields).toEqual(["Q_Mystery7"]);
    expect(result.pieces[0].id).toBe("schema:homes");
    expect(result.instruction).toMatch(/Q_Mystery7.*no document defines/);
    // Said before the general rules, so the model doesn't answer with the plain "Sorry, I don't have information".
    expect(result.instruction).toMatch(/^First: Q_Mystery7 is a column in the database/);
    expect(result.instruction).toContain("instead of the sorry line");
  });

  it("says when nothing matches", async () => {
    const result = await knowledgeAnswer(deps(), { question: "zzz qqq" });
    expect(result).toMatchObject({ outcome: "not_found", pieces: [] });
    // Said like a person at a counter, never "the reference documents".
    expect(result.instruction).toContain(NOT_COVERED);
    expect(result.instruction).not.toMatch(/reference documents/i);
  });

  it("asks for the question again when it is missing", async () => {
    for (const input of [undefined, {}, { question: "  " }, { question: 4 }, "DOM"]) {
      expect((await knowledgeAnswer(deps(), input)).outcome).toBe("needs_retry");
    }
  });

  it("reports the documents as unavailable when no pieces are built", async () => {
    const result = await knowledgeAnswer({ knowledge: () => null, embedder: fakeEmbedder(8) }, { question: "What does DOM mean?" });
    expect(result).toMatchObject({ outcome: "unavailable", pieces: [] });
  });

  it("falls back to keywords when the question can't be embedded", async () => {
    let calls = 0;
    const broken: Embedder = { ...fakeEmbedder(8), embed: async () => (calls++, Promise.reject(new Error("offline"))) };
    const index: VectorIndex = { ids: ["primer:8"], matrix: new Float32Array(8).fill(0.5), dimensions: 8, model: broken.model };
    const result = await knowledgeAnswer({ knowledge: () => buildKnowledgeBase(CHUNKS, index), embedder: broken }, { question: "What's escrow?" });
    expect(calls).toBe(1);
    expect(result.outcome).toBe("ok");
    expect(result.pieces[0].id).toBe("primer:2");
  });
});
