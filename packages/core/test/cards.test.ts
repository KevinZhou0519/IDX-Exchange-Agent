import { describe, expect, it } from "vitest";
import { CARD_INDENT, DETAIL_REMARKS_CHARS, KEEP_CARDS, REMARKS_CHARS, formatCard, formatDetails, formatComps, formatPage, summarizeComps, type ListingRow, type SoldRow } from "../src/index.ts";

const listing: ListingRow = {
  L_ListingID: "L100",
  L_Address: "100 Example Way",
  L_City: "Irvine",
  L_Zip: "92618",
  L_SystemPrice: 950_000,
  L_Keyword2: 3,
  LM_Dec_3: "3.0",
  LM_Int2_3: 1650,
  AssociationFee: 550,
  PoolPrivateYN: "1",
  ViewYN: "1",
  PhotoCount: 40,
  DaysOnMarket: 9,
  YearBuilt: 1980,
  L_DisplayId: "1000000001",
  PreviousListPrice: "1050000",
  L_Remarks: "Bright end-unit home on a quiet street with an open floor plan, an updated kitchen, a private patio and easy access to parks, schools and shopping nearby; move-in ready.",
};

describe("formatCard", () => {
  const pad = CARD_INDENT;

  it("formats the labeled card: bold number and address, then one topic per line", () => {
    expect(formatCard(listing, 1)).toBe(
      [
        "**1. 100 Example Way, Irvine 92618**",
        `${pad}Price: $950,000 (reduced from $1,050,000)`,
        `${pad}Basics: 3 bd · 3 ba · 1,650 sq ft`,
        `${pad}Details: Built 1980 · Pool · View · HOA $550/mo`,
        `${pad}Listing: 9 days on market · 40 photos · MLS \`1000000001\``,
        `${pad}Description: "Bright end-unit home on a quiet street with an open floor plan, an updated kitchen, a private patio and easy access to…"`,
      ].join("\n"),
    );
  });

  it("indents with no-break spaces, which WhatsApp keeps", () => {
    expect(CARD_INDENT).toBe("\u00a0\u00a0\u00a0");
  });

  it("says No HOA for a zero fee and HOA not listed for none", () => {
    expect(formatCard({ ...listing, AssociationFee: "0" }, 1)).toContain("Details: Built 1980 · Pool · View · No HOA");
    expect(formatCard({ ...listing, AssociationFee: null }, 1)).toContain("HOA not listed");
  });

  it("leaves out what the data doesn't have, and a line with nothing in it", () => {
    const bare = formatCard(
      {
        ...listing,
        L_Remarks: null,
        L_SystemPrice: null,
        L_Keyword2: null,
        LM_Dec_3: null,
        LM_Int2_3: null,
        YearBuilt: null,
        PoolPrivateYN: "",
        ViewYN: null,
        PreviousListPrice: null,
        PhotoCount: 0,
        DaysOnMarket: null,
      },
      2,
    );
    expect(bare).toBe(
      ["**2. 100 Example Way, Irvine 92618**", `${pad}Price: not listed`, `${pad}Details: HOA $550/mo`, `${pad}Listing: MLS \`1000000001\``].join("\n"),
    );
  });

  it("shows only the size parts it has", () => {
    expect(formatCard({ ...listing, LM_Int2_3: null }, 1)).toContain("Basics: 3 bd · 3 ba\n");
  });

  it("says 1 day and 1 photo in the singular", () => {
    expect(formatCard({ ...listing, DaysOnMarket: 1, PhotoCount: 1 }, 1)).toContain("Listing: 1 day on market · 1 photo · MLS");
  });

  it("shows a price cut only when the earlier price was higher", () => {
    expect(formatCard({ ...listing, PreviousListPrice: 900_000 }, 1)).toContain("Price: $950,000\n");
  });

  it("keeps a short description whole and cuts a long one at a word", () => {
    expect(formatCard({ ...listing, L_Remarks: "Irvine’s 🏡 home" }, 1)).toContain('Description: "Irvine’s 🏡 home"');
    const cut = formatCard(listing, 1).split("Description: ")[1];
    expect(cut.length).toBeLessThanOrEqual(REMARKS_CHARS + 3);
    expect(cut).toMatch(/ access to…"$/);
  });

  it("puts a description written over several lines on one line", () => {
    expect(formatCard({ ...listing, L_Remarks: "SINGLE STORY HOUSE! \nBeautiful   home." }, 1)).toContain('Description: "SINGLE STORY HOUSE! Beautiful home."');
  });

  it("leaves phone numbers, emails and links out of the description", () => {
    const card = formatCard({ ...listing, L_Remarks: "Sunny corner home. Call (626) 555-0100 or agent@example.com, tour at https://example.com/tour." }, 1);
    expect(card).toContain("Sunny corner home.");
    expect(card).not.toMatch(/555|example\.com/);
  });

  it("shows half baths", () => {
    expect(formatCard({ ...listing, LM_Dec_3: "2.5" }, 1)).toContain("3 bd · 2.5 ba");
  });
});

describe("formatPage", () => {
  it("page header", () => {
    const text = formatPage([listing], 1, 18);
    expect(text.startsWith("Showing 1–5 of 18")).toBe(true);
    expect(text).toContain("**1. 100 Example Way");
  });

  it("numbers continue across pages", () => {
    const text = formatPage([listing, listing, listing], 2, 8);
    expect(text.startsWith("Showing 6–8 of 8")).toBe(true);
    expect(text).toContain("**6. 100 Example Way");
  });
});

describe("comps", () => {
  const sale = (price: number, date: string, area: number | null = 1000): SoldRow => ({
    UnparsedAddress: `${price} Main St`,
    City: "Irvine",
    CloseDate: date,
    ClosePrice: price,
    LivingArea: area,
    DaysOnMarket: 30,
    BedroomsTotal: 3,
    BathroomsTotalInteger: 2,
    PropertySubType: "Condominium",
  });

  it("summarizes comps", () => {
    const summary = summarizeComps([
      sale(1_500_000, "2026-09-01"),
      sale(1_000_000, "2026-03-20", 0),
      sale(1_300_000, "2026-08-15"),
      sale(1_200_000, "2026-06-10"),
    ]);
    expect(summary.count).toBe(4);
    expect(summary.medianPrice).toBe(1_250_000);
    expect(summary.medianPricePerSqft).toBe(1300);
    expect(summary.avgDaysOnMarket).toBe(30);
    expect(summary.from).toBe("2026-03-20");
    expect(summary.to).toBe("2026-09-01");
    expect(summary.recent.map((r) => r.CloseDate)).toEqual(["2026-09-01", "2026-08-15", "2026-06-10"]);
  });

  it("formats comps and says when there are none", () => {
    const text = formatComps(summarizeComps([sale(1_200_000, "2026-06-10")]), "condos in Irvine");
    expect(text).toContain("1 sale");
    expect(text).toContain("$1,200,000");
    expect(formatComps(summarizeComps([]), "condos in Irvine")).toBe("No recent sales found for condos in Irvine.");
  });
});

describe("formatDetails", () => {
  const pad = CARD_INDENT;
  const detail = {
    ...listing,
    L_Type_: "SingleFamilyResidence",
    LotSizeSquareFeet: "8125.00",
    StoriesTotal: 1,
    GarageYN: "1",
    AttachedGarageYN: "1",
    FireplaceYN: "1",
    L_Remarks: "Single story home. ".repeat(40),
  };

  it("shows everything we have on one listing, with a longer description", () => {
    const text = formatDetails(detail, 2);
    expect(text.split("\n").slice(0, 7)).toEqual([
      "**2. 100 Example Way, Irvine 92618**",
      `${pad}Price: $950,000 (reduced from $1,050,000)`,
      `${pad}Basics: 3 bd · 3 ba · 1,650 sq ft · lot 8,125 sq ft`,
      `${pad}Home: Single family · 1 story · built 1980 · attached garage`,
      `${pad}Features: Pool · View · Fireplace`,
      `${pad}HOA: $550/mo`,
      `${pad}Listing: 9 days on market · 40 photos · MLS \`1000000001\``,
    ]);
    const about = text.split("Description: ")[1];
    expect(about.length).toBeGreaterThan(REMARKS_CHARS + 100);
    expect(about.length).toBeLessThanOrEqual(DETAIL_REMARKS_CHARS + 3);
  });

  it("has no number when the listing wasn't picked from the cards, and leaves out what it doesn't know", () => {
    const bare = formatDetails(
      { ...detail, L_Type_: "Condominium", StoriesTotal: 2, GarageYN: "", AttachedGarageYN: null, FireplaceYN: null, PoolPrivateYN: "", ViewYN: null, LotSizeSquareFeet: null, AssociationFee: "0", YearBuilt: null },
      null,
    );
    expect(bare).toContain("**100 Example Way, Irvine 92618**\n");
    expect(bare).toContain(`${pad}Home: Condo · 2 stories\n`);
    expect(bare).not.toContain("Features:");
    expect(bare).toContain(`${pad}HOA: No HOA\n`);
  });
});

describe("KEEP_CARDS", () => {
  it("forbids retyping numbers, the slip seen in evals (\"3 bd\" sent as \"3+ bd\", a year changed)", () => {
    expect(KEEP_CARDS).toMatch(/never change a number/i);
    expect(KEEP_CARDS).toContain('"3 bd" stays "3 bd"');
  });
});
