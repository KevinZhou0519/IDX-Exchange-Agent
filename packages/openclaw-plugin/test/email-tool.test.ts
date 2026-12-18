import { mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createDraftStore, type Mailer, type OutgoingEmail } from "@idx/core";
import { createTools } from "../index.ts";
import { createMailer, gmailPassword } from "../mailer.ts";
import { fakeDeps } from "./fake-deps.ts";

const content = (result: { content: { text: string }[] }) => JSON.parse(result.content[0].text);

function setup() {
  const sent: OutgoingEmail[] = [];
  const mailer: Mailer = { mode: "outbox", to: "owner@example.com", send: async (m) => (sent.push(m), { where: "outbox/1.eml" }) };
  const deps = { ...fakeDeps(12), email: { drafts: createDraftStore(), mailer } };
  return { deps, sent };
}

const MARKET = { kind: "market_report", city: "Irvine", text: "email me a weekly market report for Irvine" };

describe("draft_email and send_approved_email", () => {
  it("take no recipient: the address comes only from configuration", () => {
    const tools = createTools(setup().deps, "chat");
    for (const tool of [tools.draft_email, tools.send_approved_email]) {
      expect(Object.keys((tool.parameters as { properties: object }).properties)).not.toContain("to");
      expect(tool.description).toMatch(/approv/i);
    }
  });

  it("drafts in one run and sends only from a later run, after the user's yes", async () => {
    const { deps, sent } = setup();
    const first = createTools(deps, "chat", undefined, undefined, Date.now() - 1);
    const draft = content(await first.draft_email.execute("t1", MARKET));
    expect(draft).toMatchObject({ outcome: "pending_approval", draft: { status: "pending_approval", to: "owner@example.com" } });
    expect(draft.draft.subject).toMatch(/^Weekly market report: Irvine/);

    // The model tries to send in the same run: refused.
    expect(content(await first.send_approved_email.execute("t2", { text: "yes" })).outcome).toBe("needs_approval");
    expect(sent).toEqual([]);

    // The user's next message is a run of its own.
    await new Promise((r) => setTimeout(r, 2));
    const next = createTools(deps, "chat");
    expect(content(await next.send_approved_email.execute("t3", { text: "yes, send it" })).outcome).toBe("sent");
    expect(sent).toHaveLength(1);
  });

  it("says email isn't set up when the gateway has no email services", async () => {
    const tools = createTools(fakeDeps(1), "chat");
    expect(content(await tools.draft_email.execute("t1", MARKET)).outcome).toBe("unavailable");
  });
});

describe("createMailer", () => {
  it("writes to a local outbox when no login is configured, never emailing anyone", async () => {
    const dir = mkdtempSync(join(tmpdir(), "idx-outbox-"));
    const mailer = createMailer({}, dir);
    expect(mailer.mode).toBe("outbox");
    const { where } = await mailer.send({ to: "someone@example.org", subject: "Hi", text: "Body" });
    expect(readdirSync(dir)).toHaveLength(1);
    const file = readFileSync(where, "utf8");
    expect(file).toContain("Subject: Hi");
    expect(file).not.toContain("someone@example.org");
  });

  it("drops the spaces Google shows in an app password", () => {
    const mailer = createMailer({ EMAIL_USER: "owner@example.com", EMAIL_PASSWORD: "abcd efgh ijkl mnop" }, "/unused");
    expect(gmailPassword({ EMAIL_PASSWORD: " abcd efgh ijkl mnop " })).toBe("abcdefghijklmnop");
    expect(mailer.mode).toBe("gmail");
  });

  it("uses Gmail with the login from the environment, sending only to that same address", () => {
    const mailer = createMailer({ EMAIL_USER: "owner@example.com", EMAIL_PASSWORD: "app-password-123" }, "/unused");
    expect(mailer).toMatchObject({ mode: "gmail", to: "owner@example.com" });
    expect(JSON.stringify(mailer)).not.toContain("app-password-123");
  });
});
