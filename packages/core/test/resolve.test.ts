import { describe, expect, it } from "vitest";
import { Value } from "typebox/value";
import { ExtractionSchema, resolveExtraction, retryInstruction, type Extraction } from "../src/index.ts";
import { fixtureVocab } from "./fixtures/vocab.ts";

const handbook: Extraction = {
  text: "Show me 3-bedroom condos in Irvine under $1.5M with a pool.",
  attempt: 1,
  cities: [{ value: "Irvine", evidence: "Irvine" }],
  minBeds: { value: 3, evidence: "3-bedroom" },
  types: [{ value: "Condominium", evidence: "condos" }],
  maxPrice: { value: 1_500_000, evidence: "under $1.5M" },
  pool: { value: true, priority: "must", evidence: "with a pool" },
};

describe("resolveExtraction", () => {
  it("resolves the handbook example cleanly", () => {
    const result = resolveExtraction(handbook, fixtureVocab);
    expect(result.outcome).toBe("ok");
    expect(result.filters.cities?.[0].values).toEqual(["Irvine"]);
    expect(result.filters.types).toEqual(["Condominium"]);
    expect(result.filters.minBeds).toBe(3);
    expect(result.filters.maxPrice).toBe(1_500_000);
    expect(result.filters.pool).toEqual({ value: true, priority: "must" });
    expect(result.filters.sources).toMatchObject({ cities: "llm", maxPrice: "llm", pool: "llm" });
    expect(result.summary).toContain("Irvine");
  });

  it("asks to confirm an auto-corrected city", () => {
    const result = resolveExtraction(
      { ...handbook, text: "3br condo in irivine", cities: [{ value: "irivine", evidence: "irivine" }], maxPrice: undefined, minBeds: { value: 3, evidence: "3br" }, types: [{ value: "Condominium", evidence: "condo" }], pool: undefined },
      fixtureVocab,
    );
    expect(result.outcome).toBe("needs_confirmation");
    expect(result.issues).toEqual([expect.objectContaining({ kind: "auto_corrected", input: "irivine" })]);
  });

  describe("filters the user's words name but the call left out", () => {
    const city = { cities: [{ value: "Irvine", evidence: "Irvine" }] };
    const missed = (text: string, extra: Partial<Extraction> = {}, attempt = 1) =>
      resolveExtraction({ text, attempt, ...city, ...extra }, fixtureVocab);

    it("asks for a retry naming bedrooms, the home type and the top price", () => {
      const result = missed("3 bed condos in Irvine under $1.2M");
      expect(result.outcome).toBe("needs_retry");
      expect(result.issues.filter((i) => i.kind === "missed_filter").map((i) => i.field).sort()).toEqual(["maxPrice", "minBeds", "types"]);
      expect(result.issues.find((i) => i.field === "minBeds")?.message).toMatch(/"3 bed"/);
    });

    it("reads houses, townhomes and spelled-out bedrooms", () => {
      expect(missed("Houses in Irvine with a pool").issues.map((i) => i.field)).toContain("types");
      expect(missed("townhomes in Irvine").issues.map((i) => i.field)).toContain("types");
      expect(missed("three bedroom homes in Irvine").issues.map((i) => i.field)).toEqual(["minBeds"]);
    });

    it("is quiet when the call has the filter, the user removes it, or the words are not a filter", () => {
      expect(missed("3 bed condos in Irvine", { minBeds: { value: 3, evidence: "3 bed" }, types: [{ value: "Condominium", evidence: "condos" }] }).outcome).toBe("ok");
      expect(missed("no condos in Irvine", { excludeTypes: [{ value: "Condominium", evidence: "condos" }] }).issues).toEqual([]);
      expect(missed("forget the 3 bedrooms, Irvine", { remove: ["minBeds"] }).issues).toEqual([]);
      expect(missed("homes in Irvine near an open house this weekend").issues).toEqual([]);
    });

    it("asks for a pool the user said they want, with the field's shape", () => {
      const pool = missed("homes in Irvine with a pool").issues.find((i) => i.field === "pool");
      expect(pool?.message).toMatch(/"with a pool".*pool: \{"value":true,"priority":"must","evidence":"with a pool"\}/);
      expect(missed("pool homes in Irvine").issues.map((i) => i.field)).toEqual(["pool"]);
    });

    it("is quiet about a pool the user doesn't want or the call already has", () => {
      expect(missed("homes in Irvine without a pool").issues).toEqual([]);
      expect(missed("homes in Irvine with no pool").issues).toEqual([]);
      expect(missed("homes in Irvine with a pool", { pool: { value: true, priority: "must", evidence: "with a pool" } }).issues).toEqual([]);
    });

    it("does not read an HOA limit already quoted for maxHoa as a top price", () => {
      expect(missed("HOA under $500/month in Irvine", { maxHoa: { value: 500, evidence: "HOA under $500/month" } }).issues).toEqual([]);
    });

    it.each([
      "Homes in Irvine, and what's the difference between a condo and a townhouse?",
      "Homes in Irvine, and what's the median price of 3 bedroom condos there?",
      "Show me homes in Irvine and tell me how fast houses under $1M sell there",
      "homes in Irvine less than 5 miles from the beach",
      "homes in Irvine under 10 minutes from UCI",
      "homes in Irvine under 2000 sq ft",
      "homes in Irvine, max 2 stories",
      "homes in Irvine with up to 3 baths",
      "homes in Irvine less than 30 days on market",
      "homes in Irvine with a guest house",
      "homes in Irvine close to my parents' house",
      "homes in Irvine with a pool table",
      "condo complex with a pool in Irvine",
    ])("no missed filter: %s", (text) => {
      const extra: Partial<Extraction> = text.startsWith("condo complex") ? { types: [{ value: "Condominium", evidence: "condo" }] } : {};
      expect(missed(text, extra).issues).toEqual([]);
    });

    it("does not read a monthly HOA limit as a top price when maxHoa quotes only the amount", () => {
      expect(missed("homes in Irvine with HOA under $400", { maxHoa: { value: 400, evidence: "$400" } }).issues).toEqual([]);
    });

    it("counts words already in `wishes` as claimed", () => {
      expect(missed("homes in Irvine with a pool", { wishes: "with a pool" }).issues).toEqual([]);
    });

    it("still reads a search after a question part, and a price with k or M", () => {
      expect(missed("What 3 bed condos are there in Irvine under 1.2M?").issues.map((i) => i.field).sort()).toEqual(["maxPrice", "minBeds", "types"]);
    });

    it("lets the model resend the call when the words aren't a filter", () => {
      expect(missed("condos in Irvine").issues[0].message).toMatch(/if the user wants that as a filter, add it; if not, send the same call/);
    });

    it("never blocks the second attempt", () => {
      expect(missed("3 bed condos in Irvine under $1.2M", {}, 2).outcome).toBe("ok");
    });
  });

  it("writes a retry instruction that names the tool, attempt 2, every problem and what `text` must be", () => {
    const result = resolveExtraction({ text: "craftsman in Pasadena", attempt: 1, cities: [{ value: "Pasadena", evidence: "Pasadena" }] }, fixtureVocab);
    const issues = [{ field: "cities", kind: "evidence_mismatch" as const, input: "Pasadena", message: "cities: quote is not in the message." }];
    const instruction = retryInstruction("mls_semantic_search", issues);
    expect(instruction).toMatch(/^Call mls_semantic_search again with attempt 2/);
    expect(instruction).toContain("cities: quote is not in the message.");
    expect(instruction).toMatch(/`text` is the user's whole latest message, word for word/);
    expect(instruction).toMatch(/every `evidence` is copied from it/);
    expect(result).toBeDefined();
  });

  it("stops retrying after the second attempt", () => {
    const unknown: Extraction = { text: "homes in Gotham", attempt: 1, cities: [{ value: "Gotham", evidence: "Gotham" }] };
    expect(resolveExtraction(unknown, fixtureVocab).outcome).toBe("needs_retry");
    expect(resolveExtraction({ ...unknown, attempt: 2 }, fixtureVocab).outcome).toBe("ambiguous");
  });

  it("flags a minimum price above the maximum", () => {
    const result = resolveExtraction(
      { text: "between $2M and $1M in Irvine", attempt: 1, minPrice: { value: 2_000_000, evidence: "$2M" }, maxPrice: { value: 1_000_000, evidence: "$1M" } },
      fixtureVocab,
    );
    expect(result.issues).toEqual([expect.objectContaining({ field: "maxPrice", kind: "implausible" })]);
  });
});

describe("resolveExtraction review fixes", () => {
  const base = { attempt: 1 as const };

  it("rejects a city whose quote names a different city", () => {
    const result = resolveExtraction({ ...base, text: "condo in Tustin", cities: [{ value: "Irvine", evidence: "Tustin" }] }, fixtureVocab);
    expect(result.outcome).toBe("needs_retry");
    expect(result.issues).toEqual([expect.objectContaining({ field: "cities", kind: "evidence_mismatch" })]);
    expect(result.filters.cities).toBeUndefined();
  });

  it("rejects pool required when the quote says no pool", () => {
    const result = resolveExtraction(
      { ...base, text: "house in Orange with no pool", pool: { value: true, priority: "must", evidence: "no pool" } },
      fixtureVocab,
    );
    expect(result.issues).toEqual([expect.objectContaining({ field: "pool", kind: "evidence_mismatch" })]);
  });

  it("flags a monthly price as a rental, whatever the amount", () => {
    const result = resolveExtraction(
      { ...base, text: "place in Irvine for $12,000/month", cities: [{ value: "Irvine", evidence: "Irvine" }], maxPrice: { value: 12_000, evidence: "$12,000/month" } },
      fixtureVocab,
    );
    expect(result.outcome).toBe("ambiguous");
    expect(result.issues.map((issue) => issue.kind)).toEqual(["rental"]);
    expect(result.filters.maxPrice).toBeUndefined();
  });

  it("flags rental wording even without a price", () => {
    const result = resolveExtraction({ ...base, text: "condo to rent in Irvine", cities: [{ value: "Irvine", evidence: "Irvine" }] }, fixtureVocab);
    expect(result.outcome).toBe("ambiguous");
    expect(result.issues.map((issue) => issue.kind)).toEqual(["rental"]);
  });

  it("does not treat a monthly HOA fee as a rental", () => {
    const result = resolveExtraction(
      { ...base, text: "condo in Irvine, HOA under $500/month", cities: [{ value: "Irvine", evidence: "Irvine" }], types: [{ value: "Condominium", evidence: "condo" }], maxHoa: { value: 500, evidence: "HOA under $500/month" } },
      fixtureVocab,
    );
    expect(result.outcome).toBe("ok");
    expect(result.filters.maxHoa).toBe(500);
  });

  it("rejects a generic word in place of a dataset type", () => {
    // The format contract has the model leave types out for "homes"; the schema
    // rejects anything that is not one of the dataset's type names.
    expect(Value.Check(ExtractionSchema, { text: "homes in Irvine", attempt: 1, types: [{ value: "homes", evidence: "homes" }] })).toBe(false);
  });

  it("keeps each dataset type once when several words map to it", () => {
    const result = resolveExtraction(
      { ...base, text: "family home or house in Irvine", types: [{ value: "SingleFamilyResidence", evidence: "family home" }, { value: "SingleFamilyResidence", evidence: "house" }] },
      fixtureVocab,
    );
    expect(result.filters.types).toEqual(["SingleFamilyResidence"]);
  });

  it("tells the model to quote the whole price phrase when a quote is partial", () => {
    const result = resolveExtraction(
      { ...base, text: "condo in Irvine for 1 to 2 million", minPrice: { value: 1_000_000, evidence: "1 to" }, maxPrice: { value: 2_000_000, evidence: "2 million" } },
      fixtureVocab,
    );
    expect(result.outcome).toBe("needs_retry");
    expect(result.issues[0].message).toMatch(/quote the whole price phrase/i);
  });

  it("takes a dataset type name chosen by the model", () => {
    const result = resolveExtraction(
      { ...base, text: "condo in Irvine", cities: [{ value: "Irvine", evidence: "Irvine" }], types: [{ value: "Condominium", evidence: "condo" }] },
      fixtureVocab,
    );
    expect(result.outcome).toBe("ok");
    expect(result.filters.types).toEqual(["Condominium"]);
  });

  it("matches a capitalized city typed with a typo", () => {
    const result = resolveExtraction({ ...base, text: "condo in irivine", cities: [{ value: "Irivine", evidence: "irivine" }] }, fixtureVocab);
    expect(result.outcome).toBe("needs_confirmation");
    expect(result.filters.cities?.[0].values).toEqual(["Irvine"]);
  });

  it("reads a studio as zero bedrooms", () => {
    const result = resolveExtraction({ ...base, text: "studio in Irvine", cities: [{ value: "Irvine", evidence: "Irvine" }], minBeds: { value: 0, evidence: "studio" } }, fixtureVocab);
    expect(result.outcome).toBe("ok");
    expect(result.filters.minBeds).toBe(0);
  });
});

