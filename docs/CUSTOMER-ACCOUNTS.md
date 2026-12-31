# Customer accounts and subscriptions (M9)

## Passwordless sign-in

1. A customer requests a link at `/login` (`POST /api/auth/request-link`).
2. The app creates a random one-time token, stores only its SHA-256 hash, and emails the link.
3. Opening the email link with `GET /api/auth/verify` displays a confirmation page only; it does not consume the token. This prevents email security scanners from using the one-time link before the customer. The customer explicitly submits the confirmation form with `POST /api/auth/verify` to consume the token.
4. Successful verification creates a 30-day opaque session. The browser receives an HttpOnly, SameSite=Lax cookie; production also sets Secure.
5. Cookie-authenticated state-changing requests must send the exact configured `APP_URL` origin. Missing or mismatched Origin values are rejected with 403. This applies to logout, subscription checkout, billing portal, feature, and usage mutations.
6. `POST /api/auth/logout` revokes the session server-side and clears the cookie.

The request endpoint returns the same message for known and unknown email addresses. Tokens are random and never stored in plaintext. Configure Resend for real delivery; without `RESEND_API_KEY`, the existing local dry-run logs the email destination and does not deliver a link.

## Customer API

- `GET /api/account`: authenticated customer profile, own purchase history, and own subscription records.
- `GET /api/purchases/:id`: requires an authenticated session and verifies purchase ownership.
- `POST /api/subscriptions/checkout`: authenticated subscription Checkout; requires `STRIPE_SUBSCRIPTION_PRICE_ID` and an `Idempotency-Key` header.
- `POST /api/billing/portal`: creates a Stripe Customer Portal session for the customer's existing Stripe billing profile.

Configure the Stripe Customer Portal in the Stripe Dashboard before testing portal actions. Portal availability depends on the features enabled for the Stripe account.

## Subscription lifecycle

The subscription Checkout Session stores the internal user ID in subscription metadata. Signed Stripe webhook events `customer.subscription.created`, `customer.subscription.updated`, and `customer.subscription.deleted` are routed through the existing durable webhook outbox to an Inngest sync job. The job retrieves the current subscription from Stripe and upserts its status, price, period end, customer ID, and cancellation-at-period-end flag.

The app treats Stripe as the source of truth. Do not grant paid features based only on a browser redirect or on the local subscription row without checking its status. For real entitlements, define a product/price-to-feature mapping and explicit policy for `past_due`, `unpaid`, `paused`, and grace periods.

## Local test flow

1. Set `RESEND_API_KEY` and `EMAIL_FROM`, or use dry-run mode and inspect the local server output.
2. Start PostgreSQL, API, and Inngest; run `bun run db:push`.
3. Open `/login`, request a link, and follow the emailed or locally logged URL.
4. Confirm `GET /api/account` returns only the signed-in user's data; unauthenticated requests should return 401.
5. Set a Stripe test-mode recurring price as `STRIPE_SUBSCRIPTION_PRICE_ID`.
6. Configure the Customer Portal in Stripe Dashboard and complete a test subscription Checkout.
7. Forward subscription lifecycle events with Stripe CLI and verify the subscription row changes after the Inngest sync job runs.
8. Verify another customer cannot read the first customer's purchase or subscription data.

## Production follow-ups

This is a practice implementation, not a production identity platform. Remaining production follow-ups include session rotation and device/session management, login-link resend throttling by email (in addition to the current per-IP limit), durable email delivery, shared distributed rate limiting, and stronger abuse detection. Daily cleanup of expired login tokens and expired/revoked sessions is now scheduled through Inngest. Origin validation is implemented for cookie-authenticated mutations, but it does not by itself make this a production identity platform. Review the deployment guide before public exposure.
