export function hasCustomerSessionCookie(cookieHeader: string | undefined): boolean {
  return Boolean(cookieHeader?.split(";").some((part) => {
    const cookie = part.trim();
    return cookie.startsWith("payment_lab_session=") &&
      cookie.slice("payment_lab_session=".length).length > 0;
  }));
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
