import { createHash, randomBytes } from "node:crypto";

export const LOGIN_TOKEN_TTL_MS = 15 * 60 * 1000;
export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

export function createOpaqueToken(bytes = 32): string {
  return randomBytes(bytes).toString("base64url");
}

export function hashOpaqueToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function isValidOpaqueToken(token: string): boolean {
  return /^[A-Za-z0-9_-]{40,100}$/.test(token);
}
