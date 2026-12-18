// Week 11: how approved emails leave. With EMAIL_USER and EMAIL_PASSWORD (a
// Gmail app password) in the gateway's environment, mail goes through Gmail to
// that same address only. Without them it is written to a local outbox folder
// and nobody is emailed. The password stays inside the transport: it is never
// stored on the mailer, returned or logged.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import nodemailer from "nodemailer";
import type { Mailer } from "@idx/core";

/** Google shows app passwords as "abcd efgh ijkl mnop"; the spaces are not part of it. */
export function gmailPassword(env: Record<string, string | undefined>): string {
  return (env.EMAIL_PASSWORD ?? "").replace(/\s+/g, "");
}

export function createMailer(env: Record<string, string | undefined>, outboxDir: string): Mailer {
  const user = env.EMAIL_USER?.trim();
  const pass = gmailPassword(env);
  if (user && pass) {
    const transport = nodemailer.createTransport({ service: "gmail", auth: { user, pass } });
    return {
      mode: "gmail",
      to: user,
      async send(message) {
        // Always to the owner's own address, whatever the message says.
        await transport.sendMail({ from: user, to: user, subject: message.subject, text: message.text });
        return { where: "gmail" };
      },
    };
  }
  return {
    mode: "outbox",
    to: user || "you (test outbox)",
    async send(message) {
      mkdirSync(outboxDir, { recursive: true });
      const file = join(outboxDir, `${new Date().toISOString().replace(/[:.]/g, "-")}.eml`);
      writeFileSync(file, `To: ${user || "test outbox"}\nSubject: ${message.subject}\n\n${message.text}\n`);
      return { where: file };
    },
  };
}
