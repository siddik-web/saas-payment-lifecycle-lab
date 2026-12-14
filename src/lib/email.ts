import { Resend } from "resend";

type EmailInput = { to: string; subject: string; html: string };

export async function sendEmail(input: EmailInput): Promise<void> {
  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey) {
    console.info("[email:dry-run]", { to: input.to, subject: input.subject });
    return;
  }

  const from = process.env.EMAIL_FROM;
  if (!from) throw new Error("EMAIL_FROM is required when RESEND_API_KEY is set");

  const resend = new Resend(apiKey);
  const result = await resend.emails.send({ from, ...input });
  if (result.error) throw new Error(result.error.message);
}

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[char] ?? char);
}

export function purchaseEmailHtml(email: string, amount: number, currency: string): string {
  return `<main style="font-family:Arial,sans-serif;max-width:560px;margin:32px auto;color:#172033">
    <h1>Payment confirmed</h1>
    <p>Thanks for your purchase, ${escapeHtml(email)}.</p>
    <p>Your payment of <strong>${(amount / 100).toFixed(2)} ${escapeHtml(currency.toUpperCase())}</strong> was received.</p>
    <p>Your demo Pro access is now active.</p>
  </main>`;
}
