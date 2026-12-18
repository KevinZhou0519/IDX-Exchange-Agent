import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { NOT_COVERED, buildKnowledgeBase, createVectorStore, fakeEmbedder, normalize, type KnowledgeChunk } from "@idx/core";
import { createTools, knowledgeLoader } from "../index.ts";
import { fakeDeps } from "./fake-deps.ts";

const CHUNKS: KnowledgeChunk[] = [
  { id: "primer:8", source: "primer", title: "Primer §8 Days on Market (DOM)", text: "Primer §8 Days on Market (DOM)\nDOM counts the days a home was listed.", names: ["dom"], embed: true },
  { id: "primer:2", source: "primer", title: "Primer §2 Escrow", text: "Primer §2 Escrow\nEscrow holds the money until closing.", names: [], embed: true },
];

describe("mls_knowledge tool", () => {
  it("returns the pieces that answer the question, with the answer rules", async () => {
    const deps = { ...fakeDeps(1), knowledge: () => buildKnowledgeBase(CHUNKS, null) };
    const result = await createTools(deps, "chat-a").mls_knowledge.execute("t1", { question: "What does DOM mean?" });
    const body = JSON.parse(result.content[0].text);
    expect(body).toMatchObject({ outcome: "ok", pieces: [{ n: 1, id: "primer:8", source: "Real Estate Data Analyst Primer" }] });
    // The client doesn't need a citation; the answer still comes only from the pieces.
    expect(body.instruction).not.toMatch(/Source:/);
    expect(body.instruction).toMatch(/no source line/i);
    expect(body.instruction).toContain(NOT_COVERED);
    expect(result.details).toMatchObject({ outcome: "ok" });
  });

  it("works without a chat session, and says plainly when the documents are missing", async () => {
    const result = await createTools({ ...fakeDeps(1), knowledge: () => null }, undefined).mls_knowledge.execute("t1", { question: "What is DOM?" });
    expect(JSON.parse(result.content[0].text)).toMatchObject({ outcome: "unavailable" });
  });

  it("turns a failure into a plain instruction", async () => {
    const deps = { ...fakeDeps(1), knowledge: () => { throw new Error("disk"); } };
    const result = await createTools(deps, "chat-a").mls_knowledge.execute("t1", { question: "What is DOM?" });
    expect(result.content[0].text).toMatch(/can't look that up right now/);
  });
});

describe("knowledgeLoader", () => {
  const dir = () => mkdtempSync(join(tmpdir(), "idx-knowledge-"));

  it("is null until the pieces are built, then loads them once", () => {
    const root = dir();
    const chunks = join(root, "knowledge", "chunks.json");
    const load = knowledgeLoader(chunks, join(root, "embeddings.sqlite"), "m", 4);
    expect(load()).toBeNull();
    mkdirSync(join(root, "knowledge"));
    writeFileSync(chunks, JSON.stringify(CHUNKS));
    const kb = load();
    expect(kb?.chunks.size).toBe(2);
    expect(kb?.index).toBeNull();
    expect(load()).toBe(kb);
  });

  it("adds the knowledge vectors of the same model when they exist", async () => {
    const root = dir();
    const chunks = join(root, "chunks.json");
    writeFileSync(chunks, JSON.stringify(CHUNKS));
    const vectors = join(root, "embeddings.sqlite");
    const store = createVectorStore(vectors, "m", 4, "knowledge_embeddings");
    const [v] = await fakeEmbedder(4).embed(["x"], "document");
    store.put([{ id: "primer:8", hash: "h", vector: normalize(v) }]);
    store.close();
    expect(knowledgeLoader(chunks, vectors, "m", 4)()?.index?.ids).toEqual(["primer:8"]);
    expect(knowledgeLoader(chunks, vectors, "other-model", 4)()?.index).toBeNull();
  });
});
