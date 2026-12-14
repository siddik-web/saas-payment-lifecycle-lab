# SaaS Payment Lifecycle Lab

A hands-on TypeScript/Bun practice project for learning the complete one-time SaaS payment lifecycle with Stripe Checkout, verified webhooks, PostgreSQL/Drizzle, Inngest durable jobs, and Resend transactional email.

> Learning project only. Stripe test mode is required. Do not use real customer data or live payment keys.

## What this project teaches

- Create a pending purchase before redirecting to Stripe Checkout.
- Verify payment server-side; never trust a browser success redirect.
- Verify Stripe webhook signatures against the **raw request body**.
- Keep webhook handlers thin and enqueue durable work.
- Make event processing idempotent using Stripe event IDs and unique constraints.
- Render customer, admin, refund, and opt-in recovery notifications with reusable React Email templates.
- Distinguish partial refunds from full refunds.
- Recover abandoned checkout sessions.
- Test the integration locally with Stripe CLI and Inngest Dev Server.

## Stack

- Bun + TypeScript + Hono
- PostgreSQL + Drizzle ORM
- Stripe Checkout + Stripe webhooks
- Inngest
- Resend (email provider)
- Vitest

## Quick start

1. Install [Bun](https://bun.sh), Docker, and the [Stripe CLI](https://docs.stripe.com/stripe-cli).
2. Copy `.env.example` to `.env` and fill in test credentials.
3. Start PostgreSQL: `docker compose up -d db`
4. Install dependencies: `bun install`
5. Apply schema: `bun run db:push`
6. Start the API: `bun run dev`
7. In another terminal, start Inngest: `bun run inngest`
8. Forward Stripe events: `stripe listen --forward-to localhost:3000/api/webhooks/stripe`
9. Copy the webhook signing secret printed by Stripe CLI into `STRIPE_WEBHOOK_SECRET`.
10. Seed the test product: `bun run seed`

Open `http://localhost:3000` for the small checkout demo. Run `bun run email:preview` to generate sample HTML files in `email-previews/`.

## Environment

See [.env.example](.env.example). Never commit your real `.env` file.

## Useful commands

| Command | Purpose |
| --- | --- |
| `bun run dev` | Start API with watch mode |
| `bun run inngest` | Start Inngest Dev Server |
| `bun run seed` | Create/find the demo product and price |
| `bun run db:generate` | Generate a migration |
| `bun run db:migrate` | Apply migrations |
| `bun run db:push` | Push schema for local practice only |
| `bun run test` | Run unit tests |
| `bun run typecheck` | TypeScript check |

## Payment lifecycle

1. `POST /api/checkout` creates a pending purchase and Stripe Checkout Session.
2. Stripe redirects the customer to hosted Checkout.
3. `GET /success?session_id=...` displays a status page. The page does **not** grant access.
4. Stripe sends `checkout.session.completed`; the webhook verifies the signature and atomically records the event plus its outbox payload.
5. The webhook atomically claims the outbox row with a five-minute lease, then dispatches it to Inngest using the Stripe event ID as the stable event ID. Failed sends return the row to pending; crashed workers leave a lease that can be reclaimed after expiry.
6. A scheduled Inngest worker scans up to 50 pending or expired-lease rows every minute. Atomic database claims prevent the webhook handler and sweeper from dispatching the same row concurrently.
7. An Inngest function retrieves the session from Stripe, verifies it is paid, completes the purchase, and sends emails.
8. `charge.refunded` updates refund state monotonically; only a cumulative full refund revokes entitlement.
9. `checkout.session.expired` marks the purchase abandoned. A reminder is sent only when the customer explicitly opted in during checkout; its signed 48-hour link can be used once to create a fresh Stripe Checkout Session.


## Admin refunds (M6)

Set `ADMIN_API_TOKEN` to a long random secret. `POST /api/admin/refunds` requires `Authorization: Bearer <ADMIN_API_TOKEN>` and a unique `Idempotency-Key` header (8–255 characters). The JSON body accepts `purchaseId`, optional `amount` in the currency's minor units, and an optional `reason` (maximum 500 characters). Omit `amount` to refund the entire remaining balance. Example:

```bash
curl -X POST http://localhost:3000/api/admin/refunds \
  -H "Authorization: Bearer $ADMIN_API_TOKEN" \
  -H "Idempotency-Key: refund-purchase-123-1" \
  -H "Content-Type: application/json" \
  -d '{"purchaseId":"purchase-123","amount":500,"reason":"Customer request"}'
```

Each request is reserved under a purchase-row lock and written to `refund_audits` before calling Stripe. Pending and successful audit entries count against the remaining refundable balance; Stripe receives a stable idempotency key. Repeated requests with the same key return the existing result rather than creating another refund. Stripe webhooks remain authoritative for the final cumulative refunded amount. Protect this endpoint behind a private network or proper admin identity provider in production; the shared bearer token is a learning-project guard, not a replacement for user authentication, authorization, rotation, and audit monitoring.

## Durable side effects and recovery

Purchase and admin emails use stable keys in the `side_effects` table, so concurrent Inngest retries cannot start the same notification twice. Failed effects can be retried, and abandoned processing leases can be reclaimed after ten minutes.

Webhook outbox deliveries move to `dead_letter` after ten failed dispatch attempts. The scheduled sweeper ignores dead-letter rows; inspect the saved error and attempts before manually re-queuing one. The database ledger narrows duplicate risk, but a crash after an email provider accepts a message and before the ledger is marked complete is an external exactly-once boundary. Production systems should also use provider-side idempotency where supported.

## Email templates and abandoned checkout recovery

React Email components live in `src/emails/templates.tsx`. Generate local HTML previews with `bun run email:preview`; the generated files are written to `email-previews/` and should not be committed. Purchase, admin, refund, and opted-in recovery messages use the durable side-effect ledger.

The checkout form includes an unchecked, optional reminder-consent checkbox. The API defaults consent to false when omitted. Expired sessions are eligible for a single reminder only when consent was stored as true. Set `RECOVERY_TOKEN_SECRET` to a stable random secret of at least 32 characters. Recovery links are HMAC-signed, expire after 48 hours, and are stored as hashes. `GET /recover?token=...` validates the signature, expiry, stored hash, consent, and abandoned state before creating a brand-new Stripe Checkout Session. The token is consumed when the new session is attached to the purchase; the expired session is never reused. Keep the signing secret stable across deployments so existing links remain verifiable.

## Customer accounts and subscriptions (M9)

See [docs/CUSTOMER-ACCOUNTS.md](docs/CUSTOMER-ACCOUNTS.md) for setup and test steps. Customers can request a one-time passwordless sign-in link at `/login`; only token hashes are stored, links expire after 15 minutes, and sessions use revocable HttpOnly cookies. `GET /api/account` returns the authenticated customer's own purchases and subscriptions, and purchase lookup enforces ownership.

Set `STRIPE_SUBSCRIPTION_PRICE_ID` to a recurring test Price to enable `POST /api/subscriptions/checkout` (requires an authenticated customer and `Idempotency-Key`). Configure Stripe Customer Portal in the Dashboard; `POST /api/billing/portal` creates a customer-scoped portal session. Subscription created/updated/deleted webhooks flow through the durable outbox and an Inngest job that retrieves current Stripe state and upserts the local subscription record.

## Entitlements and feature access (M10)

The configured STRIPE_SUBSCRIPTION_PRICE_ID is the Pro plan Price. GET /api/entitlements returns the authenticated customer's plan and feature flags. A subscription grants Pro only when its Stripe-synced status is active or trialing, its Price matches the configured Pro Price, and its paid-through period has not ended. A scheduled cancellation retains access until period end; canceled, past-due, unpaid, incomplete, expired, or unknown-price subscriptions receive Free entitlements. Invoice payment success/failure events enqueue a fresh Stripe subscription retrieval so access follows the latest provider state.

Free accounts receive 3 monthly usage units; Pro accounts receive 1,000. POST /api/usage/monthly_exports/consume reserves one unit for a basic export. POST /api/features/advanced-exports/use additionally requires the Pro feature flag. Counters use UTC calendar months and a conditional PostgreSQL upsert, so concurrent requests cannot exceed the configured limit. Usage is reserved before the caller performs the export; callers should consider a release/refund flow if the operation fails.

Entitlements are read from PostgreSQL on each request rather than cached in process. This favors prompt revocation and avoids stale premium access after cancellation or failed payment. Add distributed caching later only with webhook-driven invalidation and a bounded TTL.

## Webhook events

Configure these events in Stripe test mode:

- `checkout.session.completed`
- `checkout.session.expired`
- `charge.refunded`
- `customer.subscription.created`
- `customer.subscription.updated`
- `customer.subscription.deleted`
- `invoice.payment_succeeded`
- `invoice.payment_failed`

The implementation also records processed Stripe event IDs to make webhook retries safe.

## Production hardening (M8)\n\nSee [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) for the deployment checklist. The API emits structured JSON logs with request IDs, applies process-local per-IP limits to checkout/refund/recovery routes, exposes liveness/readiness probes, and provides an admin-token-protected JSON metrics snapshot at `/metrics`. An Inngest reconciliation job runs every 15 minutes to recover paid sessions that remain pending locally and log paid Stripe sessions whose purchase metadata has no matching local record. The included limiter and metrics are process-local; use shared infrastructure for multi-replica deployments.\n\n## Security notes

- Keep Stripe secret keys and webhook secrets server-side.
- Verify webhook signatures using the unmodified raw request body.
- Do not mark an order paid based on query parameters or client callbacks.
- Use Stripe idempotency keys when creating checkout sessions.
- Use database uniqueness constraints as a second line of defense.
- In production, use migrations, managed secrets, HTTPS, monitoring, and a durable queue.
- This starter uses a demo email-based customer identity. Add real authentication and authorization before exposing it publicly.

## Suggested practice tasks

See [docs/EXERCISES.md](docs/EXERCISES.md) for the milestone checklist.

## Article that inspired this lab

[How to Build a Complete SaaS Payment Flow with Stripe, Webhooks, and Email Notifications](https://www.freecodecamp.org/news/saas-payment-flow-stripe-webhooks-email/)

This repository is an independent learning implementation, not a copy of the article's production application.
