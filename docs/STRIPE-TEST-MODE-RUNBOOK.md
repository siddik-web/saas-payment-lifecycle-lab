# Stripe test-mode lifecycle verification

This runbook is for manual end-to-end verification in a dedicated local or staging environment. Use Stripe test mode only and synthetic customer data. It does not replace automated tests.

## Safety and prerequisites

- Use Stripe test-mode API keys only (sk_test_...).
- Never paste API keys, webhook signing secrets, customer data, or .env contents into issues, pull requests, chat, or logs.
- Use a disposable database or isolated staging project. Never point the test app at production data.
- Configure STRIPE_SUBSCRIPTION_PRICE_ID and STRIPE_PRICE_ID with test-mode prices.
- Start PostgreSQL, the API, and the Inngest Dev Server. Confirm GET /health/ready succeeds.
- Forward signed test events to the local endpoint:

```bash
stripe login
stripe listen --forward-to localhost:3000/api/webhooks/stripe
```

Copy the CLI's printed whsec_... value into the local STRIPE_WEBHOOK_SECRET. Keep the listener running.

## Verification sequence

### 1. One-time successful checkout
Complete a test-mode checkout from the local UI. Confirm the success redirect does not grant access. Verify checkout.session.completed is accepted, persisted, and processed by the outbox/Inngest worker. Confirm the purchase becomes paid only after server-side Stripe session retrieval confirms payment.

**Pass:** one purchase is updated, one logical receipt side effect is recorded, and the customer receives the purchased entitlement.

### 2. Duplicate webhook delivery
Resend the same event from the Stripe test-mode Dashboard. Verify the duplicate does not create a second purchase, duplicate receipt, or repeated entitlement side effect.

**Pass:** event/outbox uniqueness and the side-effect ledger make processing idempotent.

### 3. Subscription activation and renewal
Start Pro subscription checkout with the configured recurring test price. Complete payment, wait for webhook processing, and confirm the stored Stripe identifiers and active/trialing status. Verify the authenticated entitlement endpoint reports Pro. For renewal, use Stripe test clocks where supported, or the test-mode dashboard/API lifecycle tools.

**Pass:** local state reflects Stripe's latest subscription state and Pro is available only while eligible and paid through.

### 4. Failed subscription payment
Use Stripe's documented test-mode invoice payment failure scenario. Wait for invoice.payment_failed and the resulting subscription update, then check entitlements.

**Pass:** local status reflects the failure/past-due state and Pro is removed according to the entitlement rules.

### 5. Cancellation
Cancel the test subscription in the Stripe test-mode Dashboard or customer portal. Test immediate cancellation and period-end cancellation when configured. Verify persisted state and entitlements.

**Pass:** local cancellation state matches Stripe and access follows the paid-through policy.

### 6. Partial and full refund
Complete a separate one-time test checkout. Issue a partial refund through the protected admin endpoint with a unique Idempotency-Key. Repeat the exact request with the same key, then refund the remaining balance with a new key.

**Pass:** refund audit records are present, cumulative refunded amount never decreases, and access is revoked only after a full refund.

### 7. Recovery and expiry
Abandon a checkout with recovery consent enabled until Stripe expires it (or use a controlled test-mode expiry scenario). Confirm the recovery email is sent. Repeat with consent disabled.

**Pass:** opted-in recovery uses a valid single-use link; no recovery email is sent without consent.

### 8. Retry and reconciliation
In an isolated test environment, stop the Inngest worker while delivering a valid webhook. Restart it and confirm the pending outbox item is eventually dispatched. For reconciliation, allow the scheduled job to inspect an old pending local purchase with a paid Stripe session.

**Pass:** processing recovers without duplicate side effects. Unknown paid Stripe sessions are logged for manual review; the app must not invent a local purchase or grant access.

## Evidence to capture

For each scenario, record the scenario name, UTC timestamp, Stripe test event IDs/types, expected and observed purchase/subscription status, entitlement before/after, outbox and side-effect outcome, and relevant request ID plus sanitized errors. Never include secrets or payment data.

Mark a scenario passed only after verifying both Stripe's test-mode state and persisted application state. A successful webhook HTTP response alone does not prove downstream processing completed.

## Completion criteria

Manual verification is complete when all applicable scenarios pass, retries are demonstrated, and evidence is attached to the release record. If a scenario cannot be exercised with the available Stripe test account, record it as not run; do not infer success from unit tests or documentation.
