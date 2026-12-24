export function hasCustomerSessionCookie(cookieHeader: string | undefined): boolean {
  const cookie = cookieHeader?.split(";").map((part) => part.trim())
    .find((part) => part.startsWith("payment_lab_session="));
  return Boolean(cookie && cookie.slice("payment_lab_session=".length));
}

export function isTrustedOrigin(origin: string | undefined, appUrl: string): boolean {
  if (!origin || origin === "null") return false;

  try {
    const suppliedOrigin = new URL(origin);
    const trustedOrigin = new URL(appUrl);
    return suppliedOrigin.origin === origin && suppliedOrigin.origin === trustedOrigin.origin;
  } catch {
    return false;
  }
}
