// Week 11 email agent. Every email is drafted first ("pending_approval") and
// shown to the user; it is sent only by sendApprovedEmail, in a later run, after
// the user's own yes. The recipient is fixed by configuration (the tools take no
// address), an email carries at most MAX_EMAIL_ROWS homes, and no error detail
// (which could hold a login) ever reaches a result.
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { dollars, formatCard, typeWords, type ListingRow } from "./cards.ts";
import { listingDetails } from "./details.ts";
import { marketReport, type MarketReport, type Trend } from "./market.ts";
import { recommend, type RecommendDeps } from "./recommend.ts";
import { summarize } from "./resolve.ts";
import { countListings, listingsPage, PAGE_SIZE } from "./sql.ts";

/** The most homes (rows) one email may list: no bulk export by email. */
export const MAX_EMAIL_ROWS = 50;
export const DRAFT_EXPIRY_MS = 24 * 60 * 60 * 1000;

export type EmailKind = "market_report" | "listing_alert" | "property_summary" | "recommendation_digest";
const KINDS: EmailKind[] = ["market_report", "listing_alert", "property_summary", "recommendation_digest"];

export type EmailDraft = {
  id: string;
  kind: EmailKind;
  to: string;
  subject: string;
  body: string;
  status: "pending_approval" | "sent";
  createdAt: number;
};

export type OutgoingEmail = { to: string; subject: string; text: string };

/** Sends mail. `to` is the only address it sends to: the owner's, from configuration. */
export type Mailer = { mode: "gmail" | "outbox"; to: string; send(message: OutgoingEmail): Promise<{ where: string }> };

export type DraftStore = {
  add(sessionKey: string, draft: Omit<EmailDraft, "id" | "status" | "createdAt">): EmailDraft;
  /** The chat's newest draft still waiting for approval and under a day old. */
  latestPending(sessionKey: string): EmailDraft | undefined;
  markSent(sessionKey: string, id: string): void;
};

export function createDraftStore(now: () => number = Date.now): DraftStore {
  const drafts = new Map<string, EmailDraft[]>();
  let next = 1;
  return {
    add(sessionKey, draft) {
      const saved: EmailDraft = { ...draft, id: `d${next++}`, status: "pending_approval", createdAt: now() };
      drafts.set(sessionKey, [...(drafts.get(sessionKey) ?? []), saved].slice(-10));
      return saved;
    },
    latestPending(sessionKey) {
      return (drafts.get(sessionKey) ?? []).findLast((d) => d.status === "pending_approval" && now() - d.createdAt <= DRAFT_EXPIRY_MS);
    },
    markSent(sessionKey, id) {
      const draft = drafts.get(sessionKey)?.find((d) => d.id === id);
      if (draft) draft.status = "sent";
    },
  };
}

/** Drafts in SQLite, so a "yes" still finds its draft after a restart (or in the next CLI run). */
export function createSqliteDraftStore(path: string, now: () => number = Date.now): DraftStore {
  mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec(
    "CREATE TABLE IF NOT EXISTS email_drafts (id INTEGER PRIMARY KEY AUTOINCREMENT, session_key TEXT NOT NULL, kind TEXT NOT NULL, " +
      "recipient TEXT NOT NULL, subject TEXT NOT NULL, body TEXT NOT NULL, status TEXT NOT NULL, created_at INTEGER NOT NULL)",
  );
  const insert = db.prepare(
    "INSERT INTO email_drafts (session_key, kind, recipient, subject, body, status, created_at) VALUES (?, ?, ?, ?, ?, 'pending_approval', ?)",
  );
  const pending = db.prepare(
    "SELECT id, kind, recipient, subject, body, status, created_at FROM email_drafts " +
      "WHERE session_key = ? AND status = 'pending_approval' AND created_at >= ? ORDER BY id DESC LIMIT 1",
  );
  const sent = db.prepare("UPDATE email_drafts SET status = 'sent' WHERE session_key = ? AND id = ?");
  return {
    add(sessionKey, draft) {
      const createdAt = now();
      const { lastInsertRowid } = insert.run(sessionKey, draft.kind, draft.to, draft.subject, draft.body, createdAt);
      return { ...draft, id: `d${lastInsertRowid}`, status: "pending_approval", createdAt };
    },
    latestPending(sessionKey) {
      const row = pending.get(sessionKey, now() - DRAFT_EXPIRY_MS) as
        | { id: number; kind: EmailKind; recipient: string; subject: string; body: string; created_at: number }
        | undefined;
      if (!row) return undefined;
      return { id: `d${row.id}`, kind: row.kind, to: row.recipient, subject: row.subject, body: row.body, status: "pending_approval", createdAt: Number(row.created_at) };
    },
    markSent(sessionKey, id) {
      sent.run(sessionKey, Number(id.replace(/^d/, "")));
    },
  };
}

export type EmailDeps = RecommendDeps & { drafts: DraftStore; mailer: Mailer; now?: () => number };

export type DraftResult = {
  outcome: "pending_approval" | "recipient_not_allowed" | "needs_input" | "needs_retry";
  draft?: EmailDraft;
  instruction: string;
};

export type SendResult = {
  outcome: "sent" | "needs_approval" | "no_draft" | "send_failed";
  draftId?: string;
  to?: string;
  where?: string;
  instruction: string;
};

/** WhatsApp markup to plain email text: no bold stars, code ticks or no-break indents. */
export function plainText(text: string): string {
  return text
    .replace(/\*\*([^*\n]+)\*\*/g, "$1")
    .replace(/`([^`\n]*)`/g, "$1")
    .replace(/ /g, " ");
}

const NO = /\b(no|nope|not|don'?t|do not|stop|cancel|wait|hold|later|change|edit|but|instead|first)\b|\?/i;
const YES = /^(?:\W*)(yes|yep|yeah|ya|ok|okay|sure|send|go ahead|approve|approved|confirm|confirmed|do it|please do|lgtm)\b|^\s*👍/i;

/** The user's message is a plain yes to sending: no "no", question or edit in it. */
export function isApproval(text: string | undefined): boolean {
  if (!text?.trim()) return false;
  return YES.test(text.trim()) && !NO.test(text);
}

const ADDRESS = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;

const shortDate = (date: string) =>
  new Date(`${date.slice(0, 10)}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
const shortMonth = (month: string) => new Date(`${month}-15T12:00:00Z`).toLocaleDateString("en-US", { month: "short", year: "numeric", timeZone: "UTC" });

function trendLine(label: string, t: Trend | null, show: (n: number) => string, range?: string): string {
  if (!t) return "";
  const move = t.direction === "flat" ? "about flat" : `${t.direction} ${Math.abs(t.pct)}%`;
  return `• ${label} ${move} (${range ? `${range}: ` : ""}${show(t.from)} → ${show(t.to)})`;
}

/** The weekly market report template, filled only with the report's own numbers. */
export function marketReportEmail(report: MarketReport): { subject: string; body: string } {
  const o = report.overall;
  const lines = [
    `Weekly market report: ${report.city}`,
    `Closed sales from ${shortDate(report.window.first)} to ${shortDate(report.window.last)}: ${o.sales.toLocaleString("en-US")}`,
    "",
    "At a glance",
    o.medianPrice !== null ? `• Median sale price: ${dollars(o.medianPrice)}` : "",
    o.medianPricePerSqft !== null ? `• Median price per sq ft: ${dollars(o.medianPricePerSqft)}` : "",
    o.medianDaysOnMarket !== null ? `• Typical days on market: ${o.medianDaysOnMarket}` : "",
    o.medianSaleToListPct !== null
      ? `• Buyers paid about ${o.medianSaleToListPct}% of the asking price${o.soldOverAskingPct !== null ? `; ${o.soldOverAskingPct}% sold over asking` : ""}`
      : "",
  ];
  const c = report.change;
  if (c) {
    const range = `${shortMonth(c.from)} to ${shortMonth(c.to)}`;
    const trends = [
      trendLine("Median price", c.price, dollars, range),
      trendLine("Price per sq ft", c.pricePerSqft, dollars),
      trendLine("Days on market", c.daysOnMarket, String),
    ].filter(Boolean);
    if (trends.length) lines.push("", "Trend", ...trends);
  }
  const types = report.byType.filter((t) => t.sales > 0);
  if (types.length) {
    lines.push(
      "",
      "By type of home",
      ...types.map(
        (t) => `• ${typeWords(t.type)}: ${t.sales} sales${t.medianPrice !== null ? `, median ${dollars(t.medianPrice)}` : ""}, ${t.supply.activeListings} for sale now`,
      ),
    );
  }
  const s = report.supply;
  if (s.salesPerMonth && s.monthsOfSupply !== null) {
    lines.push(
      "",
      "Supply",
      `${s.activeListings} homes are for sale now. At the current pace of about ${s.salesPerMonth} sales a month, it would take about ${s.monthsOfSupply} months to sell them all.`,
    );
  }
  // Some notes tell the model how to word an answer; an email to a person keeps only the facts.
  const notes = report.notes.filter((n) => !/\b(describe|say|tell|mention|don't|do not)\b/i.test(n));
  if (notes.length) lines.push("", ...notes);
  lines.push("", "This is market data, not financial advice. Numbers come from closed sales in the IDX Exchange sold-homes data.");
  return {
    subject: `Weekly market report: ${report.city} (sales through ${shortDate(report.window.last)})`,
    body: plainText(lines.filter((l, i, all) => l !== "" || (i > 0 && all[i - 1] !== "")).join("\n")),
  };
}

type Content = { subject: string; body: string } | { instruction: string };

async function compose(deps: EmailDeps, sessionKey: string, kind: EmailKind, fields: Record<string, unknown>, text: string): Promise<Content> {
  if (kind === "market_report") {
    const city = typeof fields.city === "string" ? fields.city.trim() : "";
    if (!city) return { instruction: "Ask the user which city the market report should cover. Draft nothing yet." };
    const result = await marketReport(deps, sessionKey, { cities: [city] });
    const report = result.outcome === "ok" ? result.reports[0] : undefined;
    if (!report) return { instruction: `${result.instruction} Draft nothing until that is settled.` };
    return marketReportEmail(report);
  }
  if (kind === "listing_alert") {
    const saved = deps.store.get(sessionKey);
    if (!saved) return { instruction: "There's no saved search yet. Ask what homes the alert should cover (a city, budget or type), and draft nothing yet." };
    const [{ total }] = await deps.db.query<{ total: number | string }>(countListings(saved.filters));
    // One page of the cheapest matches: never more than PAGE_SIZE (≤ MAX_EMAIL_ROWS) homes.
    const rows = (await deps.db.query<ListingRow>(listingsPage(saved.filters, 1))).slice(0, Math.min(PAGE_SIZE, MAX_EMAIL_ROWS));
    if (!rows.length) return { instruction: "No homes match the saved search right now, so there's nothing to send. Offer to widen the search. Draft nothing." };
    const label = summarize(saved.filters);
    const lines = [
      `Listing alert: ${label}`,
      `${Number(total)} homes for sale match your search. The ${rows.length} lowest priced:`,
      "",
      ...rows.map((row, i) => `${formatCard(row, i + 1)}\n`),
      "Reply in the chat for more homes, details on one, or a price check.",
    ];
    return { subject: `Listing alert: ${label} (${Number(total)} homes)`, body: plainText(lines.join("\n")) };
  }
  const listing = { listing: fields.listing, text };
  if (kind === "property_summary") {
    const result = await listingDetails(deps, sessionKey, listing);
    if (result.outcome !== "ok" || !result.text) return { instruction: `${result.instruction} Draft nothing yet.` };
    const address = result.text.split("\n")[0].replace(/\*\*|^\d+\.\s*/g, "");
    return { subject: `Property summary: ${address}`, body: plainText(`${result.text}\n\nThis is listing data, not an appraisal or advice.`) };
  }
  const result = await recommend(deps, sessionKey, listing);
  if (result.outcome !== "ok" || !result.text) return { instruction: `${result.instruction} Draft nothing yet.` };
  const address = result.target?.address ?? "this home";
  const body = [`Homes like ${address}`, "", result.text, result.priceCheckText ? `\n${result.priceCheckText}` : ""].join("\n");
  return { subject: `Recommendation digest: homes like ${address}`, body: plainText(body).slice(0, 20_000) };
}

const SHOW_DRAFT =
  "If the user wanted it sent to someone else (a client, a friend), say first that you can email it only to them (`to`), " +
  "and they can forward it. " +
  "Show the user the draft: who it goes to, the subject and the body, as written. Then ask exactly \"Send it?\" and stop. " +
  "Never call send_approved_email in this turn: only after the user answers yes in their next message. If they want changes, draft again.";

/** Builds an email and saves it as a draft waiting for the user's approval. Nothing is sent. */
export async function draftEmail(deps: EmailDeps, sessionKey: string, input: unknown): Promise<DraftResult> {
  const fields = input && typeof input === "object" ? (input as Record<string, unknown>) : {};
  const kind = fields.kind as EmailKind;
  if (!KINDS.includes(kind)) {
    return {
      outcome: "needs_retry",
      instruction: `Call draft_email again with \`kind\`: one of ${KINDS.join(", ")}, and \`text\`: the user's whole message.`,
    };
  }
  const text = typeof fields.text === "string" ? fields.text : "";
  const owner = deps.mailer.to.toLowerCase();
  const others = [...`${text} ${typeof fields.to === "string" ? fields.to : ""}`.matchAll(ADDRESS)].map((m) => m[0].toLowerCase()).filter((a) => a !== owner);
  if (others.length) {
    return {
      outcome: "recipient_not_allowed",
      instruction: `Say kindly that you can only email the account owner's own address (${deps.mailer.to}), not ${others.join(", ")}, and offer to send it there instead. Draft nothing until they agree.`,
    };
  }
  const content = await compose(deps, sessionKey, kind, fields, text);
  if ("instruction" in content) return { outcome: "needs_input", instruction: content.instruction };
  const draft = deps.drafts.add(sessionKey, { kind, to: deps.mailer.to, subject: content.subject, body: content.body });
  return { outcome: "pending_approval", draft, instruction: SHOW_DRAFT };
}

/**
 * Sends the chat's pending draft, only when the user's message is a plain yes
 * and the draft was made in an earlier run (`runStartedAt`: when this run's tools
 * were built). `realText` is the user's real message when OpenClaw recorded it.
 */
export async function sendApprovedEmail(
  deps: EmailDeps,
  sessionKey: string,
  input: unknown,
  ctx: { runStartedAt: number; realText?: string },
): Promise<SendResult> {
  const draft = deps.drafts.latestPending(sessionKey);
  if (!draft) {
    return { outcome: "no_draft", instruction: "There is no draft waiting to be sent. Offer to draft one (a market report, listing alert, property summary or homes like one)." };
  }
  const fields = input && typeof input === "object" ? (input as { text?: unknown }) : {};
  const said = ctx.realText ?? (typeof fields.text === "string" ? fields.text : undefined);
  if (draft.createdAt >= ctx.runStartedAt || !isApproval(said)) {
    return {
      outcome: "needs_approval",
      draftId: draft.id,
      instruction: "Nothing was sent. The user hasn't approved this draft in a new message. Show it again if needed, ask \"Send it?\" and wait for their reply.",
    };
  }
  try {
    const { where } = await deps.mailer.send({ to: draft.to, subject: draft.subject, text: draft.body });
    deps.drafts.markSent(sessionKey, draft.id);
    const mode = deps.mailer.mode === "gmail" ? `Tell the user it was sent to ${draft.to}.` : `Tell the user it was saved to the test outbox (${where}), not emailed: email isn't set up yet.`;
    return { outcome: "sent", draftId: draft.id, to: draft.to, where, instruction: mode };
  } catch {
    // The error can hold login details: it is never passed on.
    return { outcome: "send_failed", draftId: draft.id, instruction: "Say sorry, the email couldn't be sent right now; the draft is kept, so they can say yes again in a little while." };
  }
}
