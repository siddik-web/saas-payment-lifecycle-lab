import { describe, expect, it } from "vitest";
import { hasCustomerSessionCookie, isTrustedOrigin } from "./csrf";

describe("isTrustedOrigin", () => {
  it("accepts the configured application origin", () => {
    expect(isTrustedOrigin("https://billing.example.com", "https://billing.example.com/")).toBe(true);
  });

  it("rejects a different origin, including a sibling subdomain", () => {
    expect(isTrustedOrigin("https://evil.example.com", "https://billing.example.com")).toBe(false);
  });

  it("rejects missing, opaque, malformed, and non-origin values", () => {
    expect(isTrustedOrigin(undefined, "https://billing.example.com")).toBe(false);
    expect(isTrustedOrigin("null", "https://billing.example.com")).toBe(false);
    expect(isTrustedOrigin("not a url", "https://billing.example.com")).toBe(false);
    expect(isTrustedOrigin("https://billing.example.com/path", "https://billing.example.com")).toBe(false);
  });

  it("fails closed when APP_URL is invalid", () => {
    expect(isTrustedOrigin("https://billing.example.com", "invalid")).toBe(false);
  });
});

describe("hasCustomerSessionCookie", () => {
  it("detects a non-empty customer session cookie among other cookies", () => {
    expect(hasCustomerSessionCookie("theme=dark; payment_lab_session=opaque-token")).toBe(true);
  });

  it("ignores absent and cleared session cookies", () => {
    expect(hasCustomerSessionCookie(undefined)).toBe(false);
    expect(hasCustomerSessionCookie("theme=dark; payment_lab_session=")).toBe(false);
    expect(hasCustomerSessionCookie("payment_lab_session_old=token")).toBe(false);
    expect(hasCustomerSessionCookie("payment_lab_session=; payment_lab_session=opaque-token")).toBe(true);
  });
});
