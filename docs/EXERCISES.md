# Practice Exercises

Use Stripe test mode throughout. Do not add real API keys to Git.

## M1 — Foundation
- [x] Create a Bun + TypeScript API.
- [x] Add PostgreSQL and a Drizzle schema.
- [ ] Add schema migrations and verify them on a clean database.
- [ ] Add database integration tests.

## M2 — Checkout
- [x] Create a pending purchase before redirecting to Stripe.
- [x] Create a hosted Checkout Session with an idempotency key.
- [x] Keep price IDs on the server.
- [ ] Add authenticated customer accounts and ownership checks.
- [ ] Add a checkout-session status endpoint with rate limiting.

## M3 — Webhooks
- [x] Verify Stripe signatures using the raw request body.
- [x] Handle checkout completion, expiry, and refunds.
- [x] Persist verified webhook events and queue payloads atomically in a transactional inbox/outbox.
- [x] Add unit tests for event routing and unsupported event handling.
- [x] Add a scheduled outbox sweeper that retries pending rows every minute (up to 50 per run).
- [x] Add PostgreSQL integration tests for duplicate delivery, concurrent dispatch, stale-lease recovery, dispatch ordering, and late expiry events.

## M4 — Durable jobs
- [x] Add Inngest functions with retries and isolated steps.
- [x] Add a durable idempotency ledger and stable keys for customer/admin purchase emails.
- [x] Move webhook outbox rows to dead letter after ten failed dispatch attempts; add retry tests.

## M5 — Emails
- [x] Add Resend integration with local dry-run behavior.
- [x] Add a basic purchase confirmation template.
- [x] Add React Email components and a local HTML preview script.
- [x] Add admin, refund, and abandoned-checkout templates; send admin/refund messages through durable jobs. (Recovery sending remains gated on M7 consent.)

## M6 — Refunds
- [x] Distinguish partial and full refunds.
- [x] Revoke the demo entitlement only for full refunds.
- [x] Add an admin-only refund endpoint with bearer-token authorization, idempotency keys, purchase-row locking, and refund audit logs.
- [x] Test multiple partial refunds that eventually total a full refund, plus out-of-order webhook totals and over-refund validation.

## M7 — Recovery
- [x] Mark expired checkout sessions as abandoned.
- [x] Capture explicit optional consent at checkout and send a durable reminder only for consented abandoned purchases.
- [x] Use a signed 48-hour, single-use recovery link; validate its stored hash and create a fresh Stripe Checkout Session.

## M8 — Production hardening
- [x] Add structured JSON logs and request IDs.
- [x] Add per-IP rate limiting and document CSRF/authentication boundaries; production identity-provider integration remains deployment-specific.
- [x] Run CI with PostgreSQL schema setup, typecheck, unit tests, and database integration tests.
- [x] Add scheduled Stripe reconciliation for paid pending sessions and missing local purchase alerts.
- [x] Add liveness/readiness probes, authenticated process metrics, alert guidance, and deployment runbook.

## M9 — Customer accounts and subscriptions
- [x] Add passwordless email sign-in with hashed, expiring, single-use login tokens.
- [x] Add revocable HttpOnly customer sessions and logout.
- [x] Add customer purchase/subscription history and purchase ownership checks.
- [x] Add subscription Checkout with Stripe idempotency keys and authenticated Customer Portal sessions.
- [x] Sync subscription lifecycle webhooks through the durable outbox and Inngest.
- [x] Require an exact configured `APP_URL` Origin for cookie-authenticated state-changing customer routes; reject missing and cross-origin values.
- [ ] Add scheduled cleanup for expired login tokens and customer sessions.
- [ ] Replace process-local rate limiting with a shared distributed limiter before multi-instance/public production use.

## M10 — Entitlements and usage limits
- [x] Resolve Free/Pro entitlements from the latest Stripe-synced subscription and configured recurring Price.
- [x] Keep scheduled cancellations entitled through the paid period end; revoke access for canceled, unpaid, incomplete, and past-due states.
- [x] Add authenticated entitlement and feature-gate endpoints.
- [x] Add UTC monthly usage counters with atomic database reservations and Free/Pro quotas.
- [x] Refresh subscription state after invoice payment success/failure events.
- [x] Add unit coverage for plan policy, expiry, downgrade, and invoice webhook routing.
- [x] Add PostgreSQL concurrency tests proving the monthly quota cannot be exceeded by concurrent requests.
- [ ] Validate subscription activation, payment failure, and cancellation with real Stripe test-mode subscriptions.
- [ ] Add distributed caching only with a revocation-safe invalidation strategy.

## Discussion prompts

1. Why is a browser redirect insufficient proof of payment?
2. What can go wrong if the webhook sends an email before recording the event?
3. Why should a partial refund normally preserve access?
4. How would you handle a webhook arriving before the checkout session update commits?
5. How would you prevent a retry from sending duplicate emails?
