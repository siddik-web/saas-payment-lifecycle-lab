import { createHash, createHmac, timingSafeEqual } from "node:crypto";

const TOKEN_TTL_SECONDS = 48 * 60 * 60;

export function createRecoveryToken(
  purchaseId: string,
  secret: string,
  nowSeconds = Math.floor(Date.now() / 1000),
  fixedExpiresAtSeconds?: number,
): { token: string; expiresAt: Date } {
  if (!secret || secret.length < 32) throw new Error("RECOVERY_TOKEN_SECRET must contain at least 32 characters");
  const expiresAtSeconds = fixedExpiresAtSeconds ?? nowSeconds + TOKEN_TTL_SECONDS;
  if (!Number.isSafeInteger(expiresAtSeconds) || expiresAtSeconds <= nowSeconds) throw new Error("Recovery token expiry must be in the future");
  const nonce = createHmac("sha256", secret).update(`nonce:${purchaseId}:${expiresAtSeconds}`).digest("base64url");
  const payload = `${purchaseId}.${expiresAtSeconds}.${nonce}`;
  const signature = createHmac("sha256", secret).update(payload).digest("base64url");
  return {
    token: `${payload}.${signature}`,
    expiresAt: new Date(expiresAtSeconds * 1000),
  };
}

export function verifyRecoveryToken(
  token: string,
  secret: string,
  nowSeconds = Math.floor(Date.now() / 1000),
): { purchaseId: string; expiresAt: Date } | null {
  if (!secret || secret.length < 32 || token.length > 2048) return null;
  const parts = token.split(".");
  if (parts.length !== 4) return null;
  const [purchaseId, expiresText, nonce, signature] = parts;
  if (!purchaseId || !/^\d+$/.test(expiresText!) || !nonce || !signature) return null;
  const expiresAtSeconds = Number(expiresText);
  if (!Number.isSafeInteger(expiresAtSeconds) || expiresAtSeconds <= nowSeconds) return null;

  const payload = `${purchaseId}.${expiresText}.${nonce}`;
  const expected = createHmac("sha256", secret).update(payload).digest();
  let supplied: Buffer;
  try {
    supplied = Buffer.from(signature!, "base64url");
  } catch {
    return null;
  }
  if (expected.length !== supplied.length || !timingSafeEqual(expected, supplied)) return null;
  return { purchaseId, expiresAt: new Date(expiresAtSeconds * 1000) };
}

export function shouldSendRecoveryEmail(consent: boolean, purchaseStatus: string): boolean {
  return consent && purchaseStatus === "abandoned";
}

export function hashRecoveryToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export const recoveryTokenTtlSeconds = TOKEN_TTL_SECONDS;
