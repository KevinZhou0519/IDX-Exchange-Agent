import { describe, expect, it } from "vitest";
import { cleanPdfText, handbookChunks, marketChunk, primerChunks, schemaChunk, trestleChunks, type KnowledgeChunk, type MarketReport } from "../src/index.ts";

// Made-up text shaped like the real sources; never the documents themselves.

describe("cleanPdfText", () => {
  const furniture = [/^Sample Guide \| page \d+ of \d+$/, /^Confidential$/];

  it("turns tabs and runs of spaces into one space and trims each line", () => {
    expect(cleanPdfText("Days\ton\t\tMarket   is  \nhow long ", furniture)).toBe("Days on Market is\nhow long");
  });

  it("drops form feeds and the page headers and footers it is given", () => {
    const text = "first page text\nSample Guide | page 1 of 9\n\f\nConfidential\nsecond page text";
    expect(cleanPdfText(text, furniture)).toBe("first page text\nsecond page text");
  });

  it("collapses runs of blank lines into one and trims the ends", () => {
    expect(cleanPdfText("\n\none\n\n\n\ntwo\n\n", furniture)).toBe("one\n\ntwo");
  });

  it("keeps lines that only resemble furniture", () => {
    expect(cleanPdfText("Confidential details follow", furniture)).toBe("Confidential details follow");
  });
});

describe("primerChunks", () => {
  const filler = (words: number) => Array.from({ length: words }, (_, i) => `word${i}`).join(" ") + ".";
  const PRIMER = [
    "Sample Field Guide",
    "For readers new to the field",
    "1. Where Records Come From",
    "Records start in a shared listing service.",
    "2. The Deal Steps",
    "Every deal moves through steps. Here is the short list:",
    "1. Offer is made",
    "2. Offer is accepted",
    "Field Name Example Value What It Means",
    "Status Code Home is live and",
    "open to offers",
    "3. Time to Sell (TTS)",
    "Time to Sell counts the days from listing to contract.",
  ].join("\n");
  const byId = (chunks: KnowledgeChunk[]) => Object.fromEntries(chunks.map((c) => [c.id, c]));

  it("makes one piece per numbered section, titled and starting with its title", () => {
    const chunks = byId(primerChunks(PRIMER));
    expect(Object.keys(chunks)).toEqual(["primer:0", "primer:1", "primer:2", "primer:3"]);
    expect(chunks["primer:1"]).toMatchObject({
      source: "primer",
      title: "Primer §1 Where Records Come From",
      text: "Primer §1 Where Records Come From\nRecords start in a shared listing service.",
      embed: true,
    });
    expect(chunks["primer:0"]).toMatchObject({ title: "Primer: introduction", text: "Primer: introduction\nSample Field Guide\nFor readers new to the field" });
  });

  it("keeps a numbered list inside a section in that section", () => {
    const deal = byId(primerChunks(PRIMER))["primer:2"];
    expect(deal.text).toContain("1. Offer is made\n2. Offer is accepted");
    expect(deal.text).toContain("Status Code Home is live and\nopen to offers");
  });

  it("adds an abbreviation in a title to the lookup names", () => {
    expect(byId(primerChunks(PRIMER))["primer:3"].names).toEqual(["tts"]);
    expect(byId(primerChunks(PRIMER))["primer:1"].names).toEqual([]);
  });

  it("splits a section over 2,000 characters at its sub-headings, only where a sentence ended before", () => {
    const long = [
      "1. The Long Section",
      filler(150),
      "Stage One — Listing",
      filler(150),
      "Field Name Example Value What It Means",
      "Short Table Cell",
      "The table ends here.",
      "Stage Two — Closing",
      filler(150),
    ].join("\n");
    const chunks = primerChunks(long).filter((c) => c.id !== "primer:0");
    expect(chunks.map((c) => c.id)).toEqual(["primer:1.1", "primer:1.2", "primer:1.3"]);
    expect(chunks.map((c) => c.title)).toEqual([
      "Primer §1 The Long Section",
      "Primer §1 The Long Section: Stage One — Listing",
      "Primer §1 The Long Section: Stage Two — Closing",
    ]);
    expect(chunks[1].text).toContain("Short Table Cell");
    for (const c of chunks) expect(c.text.length).toBeLessThanOrEqual(2_100);
  });

  it("leaves a section of 2,000 characters or less whole", () => {
    expect(primerChunks(["1. Short", "Stage One — Listing", "Some text."].join("\n")).map((c) => c.id)).toEqual(["primer:1"]);
  });
});

describe("trestleChunks", () => {
  const TRESTLE = [
    "Sample Resource",
    "AlphaKey is the primary key of the Sample resource.",
    "Fields",
    "AlphaCount Int32 4 How many alphas the home has.",
    "AlphaPrice Decimal 14.2 The amount paid for the alpha,",
    "under the agreement.",
    "BetaSource BetaSourceList Enum A pick list of where the beta came from.",
    "GET",
    "Field Type Size Description",
    "BetaYN Boolean",
    "Whether the home has a beta.",
    "GammaKind GammaKindList",
    "Enum",
    "The kinds of gamma,",
    "InKey",
    "Key InKey",
    "listed by the agent.",
    "GammaNumeric Int64 10 GammaNumeric",
    "Expands",
    "Agent Member",
    "Name Target",
  ].join("\n");
  const byId = () => Object.fromEntries(trestleChunks(TRESTLE).map((c) => [c.id, c]));

  it("makes one piece per field, in order, after an intro piece", () => {
    expect(Object.keys(byId())).toEqual([
      "trestle:intro",
      "trestle:AlphaCount",
      "trestle:AlphaPrice",
      "trestle:BetaSource",
      "trestle:BetaYN",
      "trestle:GammaKind",
      "trestle:GammaNumeric",
    ]);
    expect(byId()["trestle:intro"]).toMatchObject({
      title: "Trestle: about the Sample resource",
      text: "Trestle: about the Sample resource\nSample Resource\nAlphaKey is the primary key of the Sample resource.",
      names: [],
    });
  });

  it("writes a field as name, type and size, then its whole definition", () => {
    expect(byId()["trestle:AlphaPrice"]).toEqual({
      id: "trestle:AlphaPrice",
      source: "trestle",
      title: "Trestle field AlphaPrice",
      text: "Trestle field AlphaPrice\nAlphaPrice (Decimal 14.2): The amount paid for the alpha, under the agreement.",
      names: ["alphaprice"],
      embed: true,
    });
  });

  it("reads pick-list fields, with Enum on the same line or the next", () => {
    expect(byId()["trestle:BetaSource"].text).toContain("BetaSource (Enum BetaSourceList): A pick list of where the beta came from.");
    expect(byId()["trestle:GammaKind"].text).toContain("GammaKind (Enum GammaKindList): The kinds of gamma, listed by the agent.");
  });

  it("drops page furniture and key markers inside definitions, and reads a definition that starts on the next line", () => {
    expect(byId()["trestle:BetaSource"].text).not.toMatch(/GET|Field Type/);
    expect(byId()["trestle:GammaKind"].text).not.toMatch(/InKey/);
    expect(byId()["trestle:BetaYN"].text).toContain("BetaYN (Boolean): Whether the home has a beta.");
  });

  it("stops at the Expands list", () => {
    expect(byId()["trestle:GammaNumeric"].text).toBe("Trestle field GammaNumeric\nGammaNumeric (Int64 10): GammaNumeric");
  });
});

describe("handbookChunks", () => {
  const HANDBOOK = [
    "Sample Schema Reference",
    "Both tables live in one schema.",
    "rets_property — Active Listings",
    "Column Type Description",
    "id INT PK Auto-increment key",
    "S_Rooms INT Rooms total",
    "S_Ref VARCHAR Reference id — joins to",
    "california_sold.RefKey",
    "S_Baths DECIMAL(4,1) Baths total",
    "S_Kind VARCHAR Subtype: House, Condo, etc. —",
    "indexed",
    "SampleAgentDirectPho",
    "ne",
    "VARCHAR Agent direct phone",
    "S_Notes MEDIUMTEXT Full notes, searchable by",
    "keyword (ft_notes)",
    "Column Type Description",
    "SampleFee INT Monthly fee",
    "california_sold — Sold Transactions",
    "Column Type Description",
    "RefKey BIGINT Unique id",
    "SampleContractDat",
    "e",
    "VARCHAR Date signed (YYYY-MM-DD)",
    "Key Join Pattern",
    "To join, match RefKey to S_Ref.",
  ].join("\n");
  const byId = () => Object.fromEntries(handbookChunks(HANDBOOK).map((c) => [c.id, c]));

  it("makes one piece per row, by table, never to be embedded", () => {
    expect(Object.keys(byId())).toEqual([
      "handbook:rets_property.id",
      "handbook:rets_property.S_Rooms",
      "handbook:rets_property.S_Ref",
      "handbook:rets_property.S_Baths",
      "handbook:rets_property.S_Kind",
      "handbook:rets_property.SampleAgentDirectPhone",
      "handbook:rets_property.S_Notes",
      "handbook:rets_property.SampleFee",
      "handbook:california_sold.RefKey",
      "handbook:california_sold.SampleContractDate",
    ]);
    expect(byId()["handbook:rets_property.S_Rooms"]).toEqual({
      id: "handbook:rets_property.S_Rooms",
      source: "handbook",
      title: "Handbook: rets_property.S_Rooms",
      text: "Handbook: rets_property.S_Rooms\nrets_property.S_Rooms (INT): Rooms total",
      names: ["s_rooms", "rets_property.s_rooms"],
      embed: false,
    });
  });

  it("reads PK and decimal types", () => {
    expect(byId()["handbook:rets_property.id"].text).toContain("rets_property.id (INT PK): Auto-increment key");
    expect(byId()["handbook:rets_property.S_Baths"].text).toContain("(DECIMAL(4,1)): Baths total");
  });

  it("joins a name wrapped over lines, but keeps a one-word line before a row as description", () => {
    expect(byId()["handbook:rets_property.SampleAgentDirectPhone"].text).toContain("(VARCHAR): Agent direct phone");
    expect(byId()["handbook:rets_property.S_Kind"].text).toContain("Subtype: House, Condo, etc. — indexed");
    expect(byId()["handbook:rets_property.S_Ref"].text).toContain("Reference id — joins to california_sold.RefKey");
    expect(byId()["handbook:california_sold.SampleContractDate"].text).toContain("Date signed (YYYY-MM-DD)");
  });

  it("continues a description over lines and across a repeated table header", () => {
    expect(byId()["handbook:rets_property.S_Notes"].text).toContain("Full notes, searchable by keyword (ft_notes)");
    expect(byId()["handbook:rets_property.SampleFee"].text).toContain("(INT): Monthly fee");
  });

  it("stops at the end of the tables", () => {
    expect(byId()["handbook:california_sold.SampleContractDate"].text).not.toContain("join");
  });
  describe("with the database's column names", () => {
    const COLUMNS = { rets_property: ["S_Kind", "LA1_UserFirstName", "L_Keyword7", "S_Date"], california_sold: [] };
    const parse = (lines: string[]) =>
      handbookChunks(["rets_property — Active Listings", "Column Type Description", ...lines, "Key Join Pattern"].join("\n"), COLUMNS);

    it("joins a name wrapped just before a capital letter", () => {
      const chunks = parse(["S_Kind VARCHAR Subtype —", "indexed", "LA1_UserFirst", "Name", "VARCHAR Agent first name"]);
      expect(chunks.map((c) => c.id)).toEqual(["handbook:rets_property.S_Kind", "handbook:rets_property.LA1_UserFirstName"]);
      expect(chunks[0].text).toContain("Subtype — indexed");
      expect(chunks[0].text).not.toContain("LA1_UserFirst");
    });

    it("joins a name wrapped just after an underscore", () => {
      const chunks = parse(["S_Kind VARCHAR Subtype", "L_", "Keyword7", "INT Sample count"]);
      expect(chunks.map((c) => c.id)).toEqual(["handbook:rets_property.S_Kind", "handbook:rets_property.L_Keyword7"]);
    });

    it("keeps a description line that starts like a row as description", () => {
      const chunks = parse(["S_Date VARCHAR Sample date, stored", "as DATE values in the export"]);
      expect(chunks.map((c) => c.id)).toEqual(["handbook:rets_property.S_Date"]);
      expect(chunks[0].text).toContain("Sample date, stored as DATE values in the export");
    });
  });
});

describe("schemaChunk", () => {
  it("lists every column with its type, in table order, with the count", () => {
    const chunk = schemaChunk("sample_table", [
      { name: "RefKey", type: "bigint" },
      { name: "SalePrice", type: "double" },
      { name: "Town", type: "varchar" },
    ]);
    expect(chunk).toEqual({
      id: "schema:sample_table",
      source: "schema",
      title: "Schema of sample_table (from the database)",
      text: "Schema of sample_table (from the database)\nsample_table has 3 columns: RefKey (bigint), SalePrice (double), Town (varchar).",
      names: ["sample_table"],
      embed: true,
    });
  });
});

describe("marketChunk", () => {
  const report: MarketReport = {
    city: "Sampletown",
    window: { first: "2030-01-01", last: "2030-06-15" },
    overall: {
      sales: 1234,
      medianPrice: 987650,
      medianPricePerSqft: 512.5,
      medianDaysOnMarket: 21,
      medianSaleToListPct: 99.1,
      soldOverAskingPct: 40.2,
      soldAfterPriceCutPct: null,
    },
    byType: [],
    byZip: [],
    byMonth: [],
    change: null,
    supply: { activeListings: 321, salesPerMonth: 205.7, monthsOfSupply: null },
    notes: [],
  };

  it("writes a dated summary in words, leaving out numbers it doesn't have", () => {
    expect(marketChunk(report, "2030-06-20")).toEqual({
      id: "market:sampletown",
      source: "market",
      title: "Market summary: Sampletown",
      text: [
        "Market summary: Sampletown",
        "Sales from 2030-01-01 to 2030-06-15: 1,234 homes sold. Median price $987,650. Median price per square foot $512.5. " +
          "Median days on market 21. Median sale-to-list ratio 99.1%. Sold over asking 40.2%.",
        "Homes for sale now: 321. About 205.7 sales a month.",
        "Snapshot made 2030-06-20; for current numbers use market_report.",
      ].join("\n"),
      names: ["sampletown"],
      embed: true,
    });
  });
});
