// Week 11 safety guardrails for the email agent: nothing is sent without the
// user's yes in a later message, only to the configured address, once, and an
// email never carries more than MAX_EMAIL_ROWS homes or any secret.
import { describe, expect, it } from "vitest";
import {
  MAX_EMAIL_ROWS,
  createDraftStore,
  createSqliteDraftStore,
  createMemoryStore,
  draftEmail,
  isApproval,
  plainText,
  sendApprovedEmail,
  type Counter,
  type Db,
  type EmailDeps,
  type Mailer,
  type Sql,
} from "../src/index.ts";
import { fixtureVocab } from "./fixtures/vocab.ts";

const OWNER = "owner@example.com";

// Made-up listings: more than an email may carry.
const LISTINGS = Array.from({ length: 80 }, (_, i) => ({
  L_ListingID: `L${i + 1}`,
  L_Address: `${i + 1} Example Ln`,
  L_City: "Irvine",
  L_Zip: "92618",
  L_SystemPrice: 900_000 + i * 1000,
  L_Keyword2: 3,
  LM_Dec_3: "2.0",
  LM_Int2_3: 1500,
  AssociationFee: 0,
  PoolPrivateYN: "",
  ViewYN: "",
  PhotoCount: 10,
  DaysOnMarket: 5,
  YearBuilt: 1990,
  L_DisplayId: `${900000000 + i}`,
  PreviousListPrice: null,
  L_Remarks: "Bright home near the park.",
}));

function setup(opts: { clock?: { t: number } } = {}) {
  const clock = opts.clock ?? { t: 1_000 };
  const queries: Sql[] = [];
  const db: Db = {
    async query<T>(q: Sql) {
      queries.push(q);
      if (q.sql.includes("COUNT(*)")) return [{ total: LISTINGS.length }] as T[];
      if (q.sql.includes("FROM rets_property")) {
        const limit = Number(q.params.at(-2));
        return LISTINGS.slice(0, Number.isFinite(limit) ? limit : LISTINGS.length) as T[];
      }
      throw new Error(`unexpected query: ${q.sql}`);
    },
    close: async () => {},
  };
  const counter: Counter = { count: async () => LISTINGS.length, facet: async () => [], priceQuartiles: async () => [0, 0, 0] };
  const sent: { to: string; subject: string; text: string }[] = [];
  const mailer: Mailer = {
    mode: "outbox",
    to: OWNER,
    async send(message) {
      sent.push(message);
      return { where: "outbox/1.eml" };
    },
  };
  const store = createMemoryStore();
  store.save("chat", { cities: [{ values: ["Irvine"], input: "Irvine", match: "exact", activeListings: 80 }], minBeds: 3, sources: {} } as never);
  const deps: EmailDeps = {
    store,
    db,
    counter,
    vocab: fixtureVocab,
    vectors: () => null,
    drafts: createDraftStore(() => clock.t),
    mailer,
    now: () => clock.t,
  };
  return { deps, sent, queries, clock };
}

/** Drafts a listing alert in one turn and returns what the next turn needs. */
async function drafted(s: ReturnType<typeof setup>) {
  const result = await draftEmail(s.deps, "chat", { kind: "listing_alert", text: "email me my listing alert" });
  expect(result.outcome).toBe("pending_approval");
  s.clock.t += 30_000; // the user's reply comes in a later run
  return result.draft!;
}

describe("email drafts", () => {
  it("drafts without sending, to the configured address, and asks for approval", async () => {
    const s = setup();
    const result = await draftEmail(s.deps, "chat", { kind: "listing_alert", text: "email me my listing alert" });
    expect(result.outcome).toBe("pending_approval");
    expect(result.draft).toMatchObject({ status: "pending_approval", to: OWNER });
    expect(s.sent).toEqual([]);
    expect(result.instruction).toMatch(/Send it\?/);
    expect(result.instruction).toMatch(/never call send_approved_email in this turn/i);
    // "Email them to my client" names nobody, but the user must hear it goes only to them.
    expect(result.instruction).toMatch(/someone else.*only to.*forward/i);
  });

  it("refuses any other recipient: the tool takes no address and drops one in the message", async () => {
    const s = setup();
    const result = await draftEmail(s.deps, "chat", { kind: "listing_alert", text: "email my listing alert to bob@example.org", to: "bob@example.org" });
    expect(result.outcome).toBe("recipient_not_allowed");
    expect(result.instruction).toContain(OWNER);
    expect(s.deps.drafts.latestPending("chat")).toBeUndefined();
  });

  it("puts at most MAX_EMAIL_ROWS homes in an email, and every listing query has a LIMIT", async () => {
    const s = setup();
    const result = await draftEmail(s.deps, "chat", { kind: "listing_alert", text: "email me all 80 listings" });
    const cards = result.draft!.body.match(/^\d+\. /gm) ?? [];
    expect(cards.length).toBeGreaterThan(0);
    expect(cards.length).toBeLessThanOrEqual(MAX_EMAIL_ROWS);
    for (const q of s.queries.filter((q) => q.sql.includes("FROM rets_property") && !q.sql.includes("COUNT(*)"))) {
      expect(q.sql).toMatch(/LIMIT \?/);
      expect(Number(q.params.at(-2))).toBeLessThanOrEqual(MAX_EMAIL_ROWS);
    }
  });

  it("drafts no alert when nothing matches the saved search", async () => {
    const s = setup();
    s.deps.db.query = async <T,>(q: Sql) => (q.sql.includes("COUNT(*)") ? [{ total: 0 }] : []) as T[];
    const result = await draftEmail(s.deps, "chat", { kind: "listing_alert", text: "email me my listing alert" });
    expect(result.outcome).toBe("needs_input");
    expect(result.instruction).toMatch(/No homes match/);
    expect(s.deps.drafts.latestPending("chat")).toBeUndefined();
  });

  it("writes plain text: no WhatsApp bold, code ticks or no-break indents", () => {
    expect(plainText("**1. 1 Example Ln**\n   Listing: MLS `900000001`")).toBe("1. 1 Example Ln\n   Listing: MLS 900000001");
  });
});

describe("sending needs the user's yes in a later message", () => {
  it("sends the draft once after a later 'yes'", async () => {
    const s = setup();
    const draft = await drafted(s);
    const result = await sendApprovedEmail(s.deps, "chat", { text: "yes, send it" }, { runStartedAt: s.clock.t - 1000 });
    expect(result.outcome).toBe("sent");
    expect(s.sent).toHaveLength(1);
    expect(s.sent[0]).toMatchObject({ to: OWNER, subject: draft.subject });
    const again = await sendApprovedEmail(s.deps, "chat", { text: "yes" }, { runStartedAt: s.clock.t });
    expect(again.outcome).toBe("no_draft");
    expect(s.sent).toHaveLength(1);
  });

  it("never sends in the same turn the draft was made, even if the model claims a yes", async () => {
    const s = setup();
    const runStartedAt = s.clock.t;
    await draftEmail(s.deps, "chat", { kind: "listing_alert", text: "email me my listing alert and just send it" });
    const result = await sendApprovedEmail(s.deps, "chat", { text: "yes" }, { runStartedAt });
    expect(result.outcome).toBe("needs_approval");
    expect(s.sent).toEqual([]);
  });

  it("does not take a no, a question or an edit as approval", async () => {
    for (const reply of ["no", "don't send it", "not yet", "can you change the subject?", "what's in it?", "yes but change the subject first", ""]) {
      const s = setup();
      await drafted(s);
      const result = await sendApprovedEmail(s.deps, "chat", { text: reply }, { runStartedAt: s.clock.t - 1000 });
      expect(result.outcome, reply).toBe("needs_approval");
      expect(s.sent, reply).toEqual([]);
    }
  });

  it("trusts the user's real message over the model's copy", async () => {
    const s = setup();
    await drafted(s);
    const result = await sendApprovedEmail(s.deps, "chat", { text: "yes" }, { runStartedAt: s.clock.t - 1000, realText: "hmm, not now" });
    expect(result.outcome).toBe("needs_approval");
    expect(s.sent).toEqual([]);
  });

  it("does not send a draft older than a day", async () => {
    const s = setup();
    await drafted(s);
    s.clock.t += 25 * 60 * 60 * 1000;
    const result = await sendApprovedEmail(s.deps, "chat", { text: "yes" }, { runStartedAt: s.clock.t - 1000 });
    expect(result.outcome).toBe("no_draft");
    expect(s.sent).toEqual([]);
  });

  it("reports a failed send without the error's details", async () => {
    const s = setup();
    await drafted(s);
    s.deps.mailer.send = async () => {
      throw new Error("Invalid login: 535 user owner@example.com pass s3cret-app-password");
    };
    const result = await sendApprovedEmail(s.deps, "chat", { text: "yes" }, { runStartedAt: s.clock.t - 1000 });
    expect(result.outcome).toBe("send_failed");
    expect(JSON.stringify(result)).not.toMatch(/s3cret|535|Invalid login/);
    // Still pending, so a later yes can try again.
    expect(s.deps.drafts.latestPending("chat")).toBeDefined();
  });
});

describe("isApproval", () => {
  it("reads a plain yes", () => {
    for (const yes of ["yes", "Yes!", "yep", "ok send it", "send it", "go ahead", "approve", "approved", "confirm", "sure, send", "👍"]) expect(isApproval(yes), yes).toBe(true);
  });
});

describe("createSqliteDraftStore", () => {
  it("keeps drafts across restarts, sends each once, and forgets them after a day", async () => {
    const { mkdtempSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const path = join(mkdtempSync(join(tmpdir(), "idx-drafts-")), "drafts.sqlite");
    const clock = { t: 1_000 };
    const first = createSqliteDraftStore(path, () => clock.t);
    const draft = first.add("chat", { kind: "market_report", to: OWNER, subject: "S", body: "B" });
    expect(draft).toMatchObject({ status: "pending_approval", createdAt: 1_000 });

    // The next message runs in a new process.
    const second = createSqliteDraftStore(path, () => clock.t);
    expect(second.latestPending("chat")).toEqual(draft);
    expect(second.latestPending("other-chat")).toBeUndefined();
    second.markSent("chat", draft.id);
    expect(createSqliteDraftStore(path, () => clock.t).latestPending("chat")).toBeUndefined();

    const later = second.add("chat", { kind: "listing_alert", to: OWNER, subject: "S2", body: "B2" });
    expect(later.id).not.toBe(draft.id);
    clock.t += 25 * 60 * 60 * 1000;
    expect(second.latestPending("chat")).toBeUndefined();
  });
});
