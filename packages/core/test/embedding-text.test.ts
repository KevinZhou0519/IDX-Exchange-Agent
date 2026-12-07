import { describe, expect, it } from "vitest";
import { listingText, MAX_TEXT_CHARS, stripContacts, textHash, type EmbedListingRow } from "../src/index.ts";

// Made-up listing; never real data.
const row: EmbedListingRow = {
  L_ListingID: "T100",
  L_Type_: "SingleFamilyResidence",
  L_City: "Sampleton",
  L_Keyword2: 3,
  LM_Dec_3: "2.0",
  LM_Int2_3: 1650,
  YearBuilt: 1925,
  L_Remarks: "Charming craftsman with\noriginal woodwork.\n\nViews of the hills.",
};

describe("stripContacts", () => {
  it("removes emails, links and phone numbers", () => {
    const text =
      "Call (949) 555-1234 or 949-555-1234, 949.555.1234, +1 949 555 1234 or 9495551234. " +
      "Email agent.name+mls@example.com, see https://example.com/tour?id=1 or www.example.com.";
    const cleaned = stripContacts(text);
    expect(cleaned).not.toMatch(/555|@|example|https?:|www\./);
    expect(cleaned).toMatch(/^Call/);
  });

  it("keeps prices, sizes, years and ZIP codes", () => {
    const text = "Priced at $1,250,000 with 2,345 sq ft, built 1925, ZIP 92618, lot 7,200.";
    expect(stripContacts(text)).toBe(text);
  });

  it("collapses newlines and repeated spaces", () => {
    expect(stripContacts("  Big yard.\n\n Quiet   street. ")).toBe("Big yard. Quiet street.");
  });
});

describe("listingText", () => {
  it("full format starts with the listing facts, in plain words", () => {
    expect(listingText(row, "full")).toBe(
      "Single Family Residence in Sampleton, CA. 3 beds, 2 baths. 1,650 sq ft. Built 1925. " +
        "Charming craftsman with original woodwork. Views of the hills.",
    );
  });

  it("remarks format is the cleaned remarks only", () => {
    expect(listingText(row, "remarks")).toBe("Charming craftsman with original woodwork. Views of the hills.");
  });

  it("leaves out missing facts", () => {
    const sparse = { ...row, L_Keyword2: null, LM_Dec_3: null, LM_Int2_3: null, YearBuilt: null, L_City: null };
    expect(listingText(sparse, "full")).toBe(
      "Single Family Residence. Charming craftsman with original woodwork. Views of the hills.",
    );
  });

  it("gives null when nothing is left to match on", () => {
    expect(listingText({ ...row, L_Remarks: null }, "full")).toBeNull();
    expect(listingText({ ...row, L_Remarks: "   " }, "remarks")).toBeNull();
    expect(listingText({ ...row, L_Remarks: " (949) 555-1234 \n agent@example.com " }, "full")).toBeNull();
  });

  it("caps very long text", () => {
    const long = listingText({ ...row, L_Remarks: "word ".repeat(5000) }, "remarks")!;
    expect(long.length).toBeLessThanOrEqual(MAX_TEXT_CHARS);
  });
});

describe("textHash", () => {
  it("is stable and changes with the text, so a format change re-embeds", () => {
    expect(textHash("a")).toBe(textHash("a"));
    expect(textHash(listingText(row, "full")!)).not.toBe(textHash(listingText(row, "remarks")!));
    expect(textHash("a")).toMatch(/^[0-9a-f]{64}$/);
  });
});
