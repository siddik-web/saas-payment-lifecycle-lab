import { describe, expect, it } from "vitest";
import {
  abandonedCheckoutEmailHtml,
  adminPurchaseEmailHtml,
  purchaseEmailHtml,
  refundEmailHtml,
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
