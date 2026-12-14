import { renderToStaticMarkup } from "react-dom/server";
import React from "react";
import {
  AdminPurchaseEmail,
  AbandonedCheckoutEmail,
  PurchaseConfirmationEmail,
  RefundEmail,
} from "../emails/templates";

type EmailInput = { to: string; subject: string; html: string };

function parseFromAddress(raw: string): { email: string; name?: string } {
  const match = /^(.+?)\s*<([^<>]+)>$/.exec(raw.trim());
  if (!match) return { email: raw.trim() };
  const name = match[1]!.trim().replace(/^"|"$/g, "");
  const email = match[2]!.trim();
  return name ? { email, name } : { email };
}

async function sendViaMailtrapSmtp(from: string, input: EmailInput): Promise<void> {
  const nodemailer = await import("nodemailer");
  const host = process.env.MAILTRAP_SMTP_HOST || "sandbox.smtp.mailtrap.io";
  const port = Number(process.env.MAILTRAP_SMTP_PORT || 2525);
  const user = process.env.MAILTRAP_SMTP_USER!;
  const pass = process.env.MAILTRAP_SMTP_PASS!;

  const transporter = nodemailer.createTransport({
    host,
    port,
    auth: { user, pass },
  });

  await transporter.sendMail({
    from,
    to: input.to,
    subject: input.subject,
    html: input.html,
  });
}

async function sendViaMailtrapApi(from: string, input: EmailInput): Promise<void> {
  const token = process.env.MAILTRAP_API_TOKEN!;
  const inboxId = process.env.MAILTRAP_INBOX_ID?.trim();
  const endpoint = inboxId
    ? `https://sandbox.api.mailtrap.io/api/send/${encodeURIComponent(inboxId)}`
    : "https://send.api.mailtrap.io/api/send";

  const response = await fetch(endpoint, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      from: parseFromAddress(from),
      to: [{ email: input.to }],
      subject: input.subject,
      html: input.html,
    }),
  });

  if (!response.ok) {
    const body = await response.text().catch(() => "");
    throw new Error(`Mailtrap API error (${response.status}): ${body || response.statusText}`);
  }
}

export async function sendEmail(input: EmailInput): Promise<void> {
  const mailtrapUser = process.env.MAILTRAP_SMTP_USER;
  const mailtrapPass = process.env.MAILTRAP_SMTP_PASS;
  const mailtrapToken = process.env.MAILTRAP_API_TOKEN;
  const resendApiKey = process.env.RESEND_API_KEY;

  if (!mailtrapUser && !mailtrapPass && !mailtrapToken && !resendApiKey) {
    console.info("[email:dry-run]", { to: input.to, subject: input.subject });
    return;
  }

  const from = process.env.EMAIL_FROM;
  if (!from) throw new Error("EMAIL_FROM is required when an email provider is configured");

  if (mailtrapUser || mailtrapPass) {
    if (!mailtrapUser || !mailtrapPass) {
      throw new Error("Both MAILTRAP_SMTP_USER and MAILTRAP_SMTP_PASS are required for Mailtrap SMTP");
    }
    await sendViaMailtrapSmtp(from, input);
    return;
  }

  if (mailtrapToken) {
    await sendViaMailtrapApi(from, input);
    return;
  }

  const { Resend } = await import("resend");
  const resend = new Resend(resendApiKey!);
  const result = await resend.emails.send({ from, ...input });
  if (result.error) throw new Error(result.error.message);
}

function render(element: React.ReactElement): string {
  return "<!doctype html>" + renderToStaticMarkup(element);
}

export function purchaseEmailHtml(email: string, amount: number, currency: string): string {
  return render(React.createElement(PurchaseConfirmationEmail, { email, amount, currency }));
}

export function adminPurchaseEmailHtml(email: string, amount: number, currency: string, sessionId: string): string {
  return render(React.createElement(AdminPurchaseEmail, { email, amount, currency, sessionId }));
}

export function refundEmailHtml(amountRefunded: number, currency: string, fullRefund: boolean): string {
  return render(React.createElement(RefundEmail, { amountRefunded, currency, fullRefund }));
}

export function abandonedCheckoutEmailHtml(checkoutUrl: string): string {
  return render(React.createElement(AbandonedCheckoutEmail, { checkoutUrl }));
}
