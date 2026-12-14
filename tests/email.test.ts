import { afterEach, describe, expect, it, vi } from "vitest";
import {
  abandonedCheckoutEmailHtml,
  adminPurchaseEmailHtml,
  purchaseEmailHtml,
  refundEmailHtml,
  sendEmail,
} from "../src/lib/email";

describe("React Email templates", () => {
  it("renders purchase confirmation and escapes customer-provided text", () => {
    const html = purchaseEmailHtml("<script>alert(1)</script>", 4900, "usd");
    expect(html).toContain("Payment confirmed");
    expect(html).toContain("&lt;script&gt;");
    expect(html).not.toContain("<script>alert(1)</script>");
    expect(html).toContain("$49.00");
  });

  it("renders the admin purchase summary", () => {
    const html = adminPurchaseEmailHtml("buyer@example.com", 1250, "usd", "cs_test_123");
    expect(html).toContain("buyer@example.com");
    expect(html).toContain("cs_test_123");
    expect(html).toContain("$12.50");
  });

  it("renders full and partial refund messaging", () => {
    expect(refundEmailHtml(4900, "usd", true)).toContain("access has been revoked");
    expect(refundEmailHtml(1200, "usd", false)).toContain("access remains active");
  });

  it("renders the abandoned checkout reminder with its recovery URL", () => {
    const html = abandonedCheckoutEmailHtml("https://example.com/recover?token=preview");
    expect(html).toContain("https://example.com/recover?token=preview");
    expect(html).toContain("explicitly opted in");
  });
});

describe("sendEmail Mailtrap integration", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("uses dry-run logging when no provider credentials are set", async () => {
    vi.stubEnv("MAILTRAP_SMTP_USER", "");
    vi.stubEnv("MAILTRAP_SMTP_PASS", "");
    vi.stubEnv("MAILTRAP_API_TOKEN", "");
    vi.stubEnv("RESEND_API_KEY", "");
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const infoSpy = vi.spyOn(console, "info").mockImplementation(() => {});

    await sendEmail({ to: "buyer@example.com", subject: "Test", html: "<p>Hi</p>" });

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(infoSpy).toHaveBeenCalledWith("[email:dry-run]", { to: "buyer@example.com", subject: "Test" });
  });

  it("sends through Mailtrap Sandbox API when MAILTRAP_API_TOKEN and MAILTRAP_INBOX_ID are set", async () => {
    vi.stubEnv("MAILTRAP_SMTP_USER", "");
    vi.stubEnv("MAILTRAP_SMTP_PASS", "");
    vi.stubEnv("MAILTRAP_API_TOKEN", "mt_token_123");
    vi.stubEnv("MAILTRAP_INBOX_ID", "987654");
    vi.stubEnv("EMAIL_FROM", "Payment Lab <no-reply@example.com>");

    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ success: true }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    await sendEmail({ to: "buyer@example.com", subject: "Receipt", html: "<p>Paid</p>" });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("https://sandbox.api.mailtrap.io/api/send/987654");
    expect(init.method).toBe("POST");
    expect(init.headers).toMatchObject({
      Authorization: "Bearer mt_token_123",
      "Content-Type": "application/json",
    });
    expect(JSON.parse(init.body)).toEqual({
      from: { email: "no-reply@example.com", name: "Payment Lab" },
      to: [{ email: "buyer@example.com" }],
      subject: "Receipt",
      html: "<p>Paid</p>",
    });
  });

  it("sends through Mailtrap Sending API when MAILTRAP_INBOX_ID is omitted", async () => {
    vi.stubEnv("MAILTRAP_SMTP_USER", "");
    vi.stubEnv("MAILTRAP_SMTP_PASS", "");
    vi.stubEnv("MAILTRAP_API_TOKEN", "mt_token_live");
    vi.stubEnv("MAILTRAP_INBOX_ID", "");
    vi.stubEnv("EMAIL_FROM", "no-reply@example.com");

    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ success: true }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    await sendEmail({ to: "buyer@example.com", subject: "Receipt", html: "<p>Paid</p>" });

    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("https://send.api.mailtrap.io/api/send");
    expect(JSON.parse(init.body).from).toEqual({ email: "no-reply@example.com" });
  });

  it("throws when Mailtrap API returns a non-OK response", async () => {
    vi.stubEnv("MAILTRAP_SMTP_USER", "");
    vi.stubEnv("MAILTRAP_SMTP_PASS", "");
    vi.stubEnv("MAILTRAP_API_TOKEN", "bad_token");
    vi.stubEnv("MAILTRAP_INBOX_ID", "987654");
    vi.stubEnv("EMAIL_FROM", "no-reply@example.com");

    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("Unauthorized", { status: 401 })));

    await expect(sendEmail({ to: "buyer@example.com", subject: "Receipt", html: "<p>Paid</p>" }))
      .rejects.toThrow("Mailtrap API error (401): Unauthorized");
  });

  it("requires both MAILTRAP_SMTP_USER and MAILTRAP_SMTP_PASS when configuring Mailtrap SMTP", async () => {
    vi.stubEnv("MAILTRAP_SMTP_USER", "smtp_user");
    vi.stubEnv("MAILTRAP_SMTP_PASS", "");
    vi.stubEnv("EMAIL_FROM", "no-reply@example.com");

    await expect(sendEmail({ to: "buyer@example.com", subject: "Receipt", html: "<p>Paid</p>" }))
      .rejects.toThrow("Both MAILTRAP_SMTP_USER and MAILTRAP_SMTP_PASS are required for Mailtrap SMTP");
  });
});
