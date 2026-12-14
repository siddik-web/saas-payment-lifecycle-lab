import { describe, expect, it } from "vitest";
import {
  createRecoveryToken,
  hashRecoveryToken,
  shouldSendRecoveryEmail,
  verifyRecoveryToken,
} from "../src/lib/recovery";

const secret = "test-only-recovery-secret-with-more-than-32-characters";

describe("abandoned checkout recovery tokens", () => {
  it("creates a signed token that can be verified until its expiry", () => {
    const created = createRecoveryToken("purchase-123", secret, 1_800_000_000);
    const verified = verifyRecoveryToken(created.token, secret, 1_800_000_001);
    expect(verified?.purchaseId).toBe("purchase-123");
    expect(verified?.expiresAt).toEqual(created.expiresAt);
  });

  it("rejects expired, modified, and incorrectly signed tokens", () => {
    const created = createRecoveryToken("purchase-123", secret, 1_800_000_000);
    expect(verifyRecoveryToken(created.token, secret, 1_800_000_000 + 48 * 60 * 60)).toBeNull();
    expect(verifyRecoveryToken(created.token + "x", secret, 1_800_000_001)).toBeNull();
    expect(verifyRecoveryToken(created.token, "a-different-secret-that-is-long-enough-to-pass")).toBeNull();
  });

  it("requires a strong signing secret", () => {
    expect(() => createRecoveryToken("purchase-123", "short")).toThrow("at least 32 characters");
    expect(verifyRecoveryToken("anything", "short")).toBeNull();
  });

  it("reconstructs the same token for durable job retries", () => {
    const first = createRecoveryToken("purchase-123", secret, 1_800_000_000);
    const retry = createRecoveryToken(
      "purchase-123",
      secret,
      1_800_000_001,
      Math.floor(first.expiresAt.getTime() / 1000),
    );
    expect(retry.token).toBe(first.token);
    expect(hashRecoveryToken(retry.token)).toBe(hashRecoveryToken(first.token));
  });

  it("sends reminders only for abandoned purchases with explicit consent", () => {
    expect(shouldSendRecoveryEmail(true, "abandoned")).toBe(true);
    expect(shouldSendRecoveryEmail(false, "abandoned")).toBe(false);
    expect(shouldSendRecoveryEmail(true, "completed")).toBe(false);
    expect(shouldSendRecoveryEmail(false, "pending")).toBe(false);
  });
});
