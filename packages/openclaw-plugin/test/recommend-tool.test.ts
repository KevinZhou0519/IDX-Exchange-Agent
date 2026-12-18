import { describe, expect, it } from "vitest";
import { KEEP_CARDS, createMemoryStore, createMessageLog, type Counter, type Db, type Sql, type TargetRow } from "@idx/core";
import { fixtureVocab } from "../../core/test/fixtures/vocab.ts";
import { createTools, type PluginDeps } from "../index.ts";

const details = (result: { details: unknown }) => result.details as Record<string, any>;
const content = (result: { content: { text: string }[] }) => JSON.parse(result.content[0].text);

// Made-up listings; never real data.
const home = (id: string, over: Partial<TargetRow> = {}): TargetRow => ({
  L_ListingID: id, L_Type_: "SingleFamilyResidence", L_Address: `${id} Example Ave`, L_City: "Sampleton", L_Zip: "90000",
  L_SystemPrice: 1_000_000, L_Keyword2: 3, LM_Dec_3: "2.0", LM_Int2_3: 1500, AssociationFee: null, PoolPrivateYN: null,
  ViewYN: null, PhotoCount: 10, DaysOnMarket: 5, YearBuilt: 1950, L_DisplayId: `9000000${id.slice(1)}`, PreviousListPrice: null,
  L_Remarks: `Made-up home ${id}: ${"abcdefghij".split("").map((c) => c + id).join(" ")}.`, ...over,
});
const LISTINGS = [home("T1", { L_Address: "12 Example Ln" }), ...[1, 2, 3, 4, 5, 6].map((n) => home(`A${n}`, { L_SystemPrice: 1_000_000 + n * 30_000 }))];

function deps(): PluginDeps {
  const db: Db = {
    async query<T>(q: Sql) {
      if (q.sql.includes("MIN(CloseDate)")) return [{ first: "2026-03-18", last: "2026-09-17" }] as T[];
      if (q.sql.includes("FROM california_sold")) return [500, 490, 510, 500, 505].map((p) => ({ ClosePrice: p * 1500, LivingArea: 1500 })) as T[];
      if (q.sql.includes("WHERE L_ListingID = ?")) return LISTINGS.filter((l) => l.L_ListingID === q.params[0]) as T[];
      if (q.sql.includes("WHERE L_DisplayId = ?")) return LISTINGS.filter((l) => l.L_DisplayId === q.params[0]) as T[];
      if (q.sql.includes("L_Address LIKE ?")) return LISTINGS.filter((l) => l.L_Address!.includes("Example Ave")) as T[];
      if (q.sql.includes("L_ListingID <> ?")) return LISTINGS.filter((l) => l.L_ListingID !== q.params.at(-1)) as T[];
      if (q.sql.includes("L_ListingID IN")) return LISTINGS.filter((l) => q.params.includes(l.L_ListingID)) as T[];
      throw new Error(`unexpected query: ${q.sql}`);
    },
    close: async () => {},
  };
  const counter: Counter = { count: async () => 0, facet: async () => [], priceQuartiles: async () => [0, 0, 0] };
  const store = createMemoryStore();
  store.saveShown("chat", [{ n: 1, listingId: "T1" }]);
  return { store, db, counter, vocab: fixtureVocab, embedder: { model: "none", dimensions: 2, embed: async () => [] } as never, vectors: () => null, knowledge: () => null };
}

describe("mls_recommend", () => {
  it("is described for 'more like this one' by card, MLS# or address, and not for sold prices", () => {
    const tool = createTools(deps(), "chat").mls_recommend;
    expect(tool.name).toBe("mls_recommend");
    expect(tool.description).toMatch(/more like/i);
    expect(tool.description).toMatch(/MLS#/);
    expect(tool.description).toContain("not for what homes like the search sold for (show_sold_comps)");
  });

  it("returns 5 numbered matches with why each is similar, and the price check", async () => {
    const result = await createTools(deps(), "chat").mls_recommend.execute("t1", { listing: "1", text: "more like that one" });
    const body = content(result);
    expect(body.outcome).toBe("ok");
    expect(body.matches.map((m: { n: number }) => m.n)).toEqual([1, 2, 3, 4, 5]);
    expect(body.matches[0].because).toContain("same city");
    expect(body.text).toMatch(/^\*\*1\. A1 Example Ave/);
    expect(body.priceCheckText).toMatch(/This is market data, not an appraisal\.$/);
    expect(body.instruction).toMatch(/never call a price high, low, a good deal/i);
    expect(body.instruction).toContain(KEEP_CARDS);
    // Code Mode hands the model `details`, so it has everything too.
    expect(details(result).matches).toHaveLength(5);
  });

  it("matches on the facts only without listing vectors, and says so", async () => {
    const body = content(await createTools(deps(), "chat").mls_recommend.execute("t1", { listing: "1", text: "more like that one" }));
    expect(body.factsOnly).toBe(true);
    expect(body.instruction).toMatch(/facts only/);
  });

  it("asks which listing when the card number isn't among the last shown", async () => {
    const body = content(await createTools(deps(), "chat").mls_recommend.execute("t1", { listing: "4", text: "more like that one" }));
    expect(body.outcome).toBe("needs_listing");
    expect(body.instruction).toMatch(/Ask which listing they mean/);
  });

  it("lists the homes an address matches and asks which one", async () => {
    const body = content(await createTools(deps(), "chat").mls_recommend.execute("t1", { listing: "Example Ave", text: "more like that one" }));
    expect(body.outcome).toBe("ambiguous");
    expect(body.candidates).toHaveLength(3);
    expect(body.instruction).toMatch(/ask which one/);
  });

  it("takes the user's whole message, so a sensitive part is caught even without the real message", async () => {
    const tool = createTools(deps(), "chat").mls_recommend;
    expect(tool.parameters.required).toEqual(["listing", "text"]);
    const body = content(await tool.execute("t1", { listing: "1", text: "something like the first one but in a safer area" }));
    expect(body).toMatchObject({ outcome: "ok", declinedPart: "safety" });
  });

  it("declines a sensitive part of the user's message first", async () => {
    const d = deps();
    const messages = createMessageLog();
    messages.record("chat", "more like the first one but in a safer neighborhood");
    const body = content(await createTools(d, "chat", messages).mls_recommend.execute("t1", { listing: "1", text: "more like that one" }));
    expect(body).toMatchObject({ outcome: "ok", declinedPart: "safety" });
  });
});

describe("listing_details", () => {
  it("is described for 'tell me more' about one listing, and sends 'more like' elsewhere", () => {
    const tool = createTools(deps(), "chat").listing_details;
    expect(tool.name).toBe("listing_details");
    expect(tool.description).toMatch(/tell me more/i);
    expect(tool.description).toMatch(/not for homes like it.*mls_recommend/i);
  });

  it("returns the listing's details for the card the user named", async () => {
    const result = await createTools(deps(), "chat").listing_details.execute("t1", { listing: "1", text: "tell me more about the first one" });
    const body = content(result);
    expect(body.outcome).toBe("ok");
    expect(body.text).toMatch(/^\*\*1\. /);
    expect(body.instruction).toContain(KEEP_CARDS);
    expect(details(result).text).toBe(body.text);
  });
});
