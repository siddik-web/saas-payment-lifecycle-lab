import { renderToStaticMarkup } from "react-dom/server";
import React from "react";
import {
  AdminPurchaseEmail,
  AbandonedCheckoutEmail,
  PurchaseConfirmationEmail,
  RefundEmail,
} from "../emails/templates";

type EmailInput = { to: string; subject: string; html: string };

export async function sendEmail(input: EmailInput): Promise<void> {
  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey) {
    console.info("[email:dry-run]", { to: input.to, subject: input.subject });
    return;
  }

  const from = process.env.EMAIL_FROM;
  if (!from) throw new Error("EMAIL_FROM is required when RESEND_API_KEY is set");

  const { Resend } = await import("resend");
  const resend = new Resend(apiKey);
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
