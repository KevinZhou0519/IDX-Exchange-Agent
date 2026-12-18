import { describe, expect, it } from "vitest";
import { marketReportEmail, type MarketReport } from "../src/index.ts";

// Made-up numbers.
const stats = (sales: number, price: number) => ({
  sales,
  medianPrice: price,
  medianPricePerSqft: 820,
  medianDaysOnMarket: 24,
  medianSaleToListPct: 98.5,
  soldOverAskingPct: 35,
  soldAfterPriceCutPct: 20,
});

const report: MarketReport = {
  city: "Sampleton",
  window: { first: "2026-03-18", last: "2026-09-17" },
  overall: stats(1420, 1_250_000),
  byType: [
    { type: "SingleFamilyResidence", supply: { activeListings: 200, salesPerMonth: 50, monthsOfSupply: 4 }, ...stats(300, 1_500_000) },
    { type: "Condominium", supply: { activeListings: 100, salesPerMonth: 20, monthsOfSupply: 5 }, ...stats(120, 800_000) },
  ],
  byZip: [],
  byMonth: [
    { month: "2026-08", partial: false, sales: 70, medianPrice: 1_200_000, medianPricePerSqft: 800, medianDaysOnMarket: 22 },
    { month: "2026-09", partial: true, sales: 30, medianPrice: 1_260_000, medianPricePerSqft: 830, medianDaysOnMarket: 25 },
  ],
  change: {
    from: "2026-04",
    to: "2026-08",
    price: { from: 1_150_000, to: 1_200_000, pct: 4.3, direction: "up" },
    pricePerSqft: null,
    daysOnMarket: { from: 20, to: 22, pct: 10, direction: "up" },
  },
  supply: { activeListings: 300, salesPerMonth: 70, monthsOfSupply: 4.3 },
  notes: ["September is still in progress.", "Monthly medians swing with the mix; describe the trend from the first to the last full month, not month by month."],
};

describe("marketReportEmail", () => {
  it("fills the weekly report template from the report's own numbers", () => {
    const { subject, body } = marketReportEmail(report);
    expect(subject).toBe("Weekly market report: Sampleton (sales through Sep 17, 2026)");
    expect(body).toContain("Closed sales from Mar 18, 2026 to Sep 17, 2026: 1,420");
    expect(body).toContain("• Median sale price: $1,250,000");
    expect(body).toContain("• Median price per sq ft: $820");
    expect(body).toContain("• Typical days on market: 24");
    expect(body).toContain("• Buyers paid about 98.5% of the asking price; 35% sold over asking");
    expect(body).toContain("• Median price up 4.3% (Apr 2026 to Aug 2026: $1,150,000 → $1,200,000)");
    expect(body).toContain("• Days on market up 10% (20 → 22)");
    expect(body).not.toContain("Price per sq ft up");
    expect(body).toContain("• Single family: 300 sales, median $1,500,000, 200 for sale now");
    expect(body).toContain("300 homes are for sale now. At the current pace of about 70 sales a month, it would take about 4.3 months to sell them all.");
    expect(body).toContain("September is still in progress.");
    // Notes written as instructions to the model stay out of an email to a person.
    expect(body).not.toMatch(/describe the trend/);
    expect(body).toMatch(/market data, not financial advice/i);
    // Plain text for email.
    expect(body).not.toMatch(/\*\*|`| /);
  });
});
