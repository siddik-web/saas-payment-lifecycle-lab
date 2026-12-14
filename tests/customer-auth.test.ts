import { describe, expect, it } from "vitest";
import { createOpaqueToken, hashOpaqueToken, isValidOpaqueToken } from "../src/lib/customer-auth";

describe("customer authentication tokens", () => {
  it("creates opaque high-entropy tokens and hashes them deterministically", () => {
    const token = createOpaqueToken();
    expect(isValidOpaqueToken(token)).toBe(true);
    expect(hashOpaqueToken(token)).toBe(hashOpaqueToken(token));
    expect(hashOpaqueToken(token)).not.toBe(token);
  });

  it("rejects malformed or short tokens", () => {
    expect(isValidOpaqueToken("short")).toBe(false);
    expect(isValidOpaqueToken("x".repeat(200))).toBe(false);
    expect(isValidOpaqueToken("not a token".repeat(5))).toBe(false);
  });

  it("generates different values for independent login attempts", () => {
    expect(createOpaqueToken()).not.toBe(createOpaqueToken());
  });
});
