# SaaS Payment Lifecycle Lab

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.7-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Bun](https://img.shields.io/badge/Bun-Runtime-000000?logo=bun&logoColor=white)](https://bun.sh/)
[![PostgreSQL](https://img.shields.io/badge/PostgreSQL-Drizzle_ORM-4169E1?logo=postgresql&logoColor=white)](https://orm.drizzle.team/)
[![Stripe](https://img.shields.io/badge/Stripe-Test_Mode-635BFF?logo=stripe&logoColor=white)](https://stripe.com/)

A hands-on TypeScript and Bun reference implementation for learning and practicing the end-to-end SaaS payment lifecycle—covering Stripe Checkout, signature-verified webhooks, a PostgreSQL transactional outbox, Inngest durable background jobs, subscriptions, usage-based entitlements, idempotent refunds, and transactional emails.

> [!WARNING]
> **Not production-ready.** This repository is an educational reference implementation under active development. Use Stripe test mode (`sk_test_...`) and synthetic data only. Do not use live payment keys or real customer data. Review [the deployment checklist](docs/DEPLOYMENT.md) and complete the production-readiness gates before any live deployment.

## Project Status

- **Stage:** Learning/reference implementation; M1–M10 features are documented, with remaining verification and hardening tracked in the roadmap.
- **Next milestone:** M11 — production hardening and payment lifecycle verification.
- **Stability:** APIs, database schema, and configuration may change while the project evolves. Pin a commit if you experiment with it.
- **Product scope:** This is not yet a hosted billing service, a drop-in billing SDK, or a production-ready WordPress licensing platform.

See the [implementation roadmap](docs/ROADMAP.md) for planned milestones and acceptance criteria, and [practice exercises](docs/EXERCISES.md) for the implementation checklist.

---

## Table of Contents

- [Project Status](#project-status)
- [Who This Project Is For](#who-this-project-is-for)
- [Features](#features)
- [Tech Stack](#tech-stack)
- [Architecture & Payment Flow](#architecture--payment-flow)
- [Quick Start](#quick-start)
- [Environment Configuration](#environment-configuration)
- [Available Scripts](#available-scripts)
- [API Overview](#api-overview)
- [Database Schema](#database-schema)
- [Key Design Patterns](#key-design-patterns)
- [Webhook Events](#webhook-events)
- [Security Considerations](#security-considerations)
- [Documentation & Exercises](#documentation--exercises)
- [Contributing](#contributing)
- [License](#license)

---

## Who This Project Is For

This project is intended for developers who want to study the payment lifecycle behind a small SaaS application: checkout, webhook verification, durable event processing, subscriptions, refunds, customer access, and usage limits. It is suitable for local experimentation, code review, and learning exercises.

It is not a turnkey payment product. You are responsible for reviewing the implementation, adapting it to your business and jurisdiction, and completing the security, operational, and provider-specific work described in the roadmap before production use.

## Features

- **Server-Verified Checkout**: Creates a pending purchase record before redirecting to Stripe Checkout; never trusts client-side redirects to grant access.
- **Raw-Body Webhook Verification**: Verifies Stripe webhook signatures against the unmodified raw request body.
- **Transactional Outbox & Sweeper**: Atomically records Stripe events and outbox payloads, claims rows with a 5-minute lease, dispatches to Inngest, and sweeps missed/expired rows every minute (dead-lettering after 10 failed attempts).
- **Durable Side-Effect Ledger**: Deduplicates transactional emails using stable keys in `side_effects` with 10-minute reclaimable processing leases.
- **One-Time Purchases & Refunds**: Supports partial and full refunds via `POST /api/admin/refunds` with `Idempotency-Key` enforcement, row-level locking, `refund_audits` tracking, and monotonic refund state updates.
- **Subscriptions & Customer Portal**: Passwordless magic-link customer authentication (`/login`), revocable `HttpOnly` session cookies, recurring Stripe Checkout, and Stripe Customer Portal integration.
- **Real-Time Entitlements & Usage Metering**: PostgreSQL-backed Pro/Free entitlement checks and atomic UTC-monthly usage counters (`3` Free / `1,000` Pro monthly units).
- **Opt-In Abandoned Checkout Recovery**: Sends a single HMAC-signed, 48-hour, one-time recovery link when an opted-in checkout session expires.
- **Transactional Email Previews**: Reusable React Email templates (`src/emails/templates.tsx`) with Mailtrap (local sandbox) and Resend support.
- **Production Hardening Primitives**: Structured JSON logging with request IDs, PostgreSQL-backed distributed per-IP rate limiting and per-email magic-link throttling, `/health/live` & `/health/ready` probes, `/metrics`, and a 15-minute Stripe reconciliation job.

---

## Tech Stack

| Layer | Technology |
| --- | --- |
| **Runtime & Language** | [Bun](https://bun.sh/) + [TypeScript](https://www.typescriptlang.org/) |
| **HTTP Framework** | [Hono](https://hono.dev/) |
| **Database & ORM** | [PostgreSQL](https://www.postgresql.org/) + [Drizzle ORM](https://orm.drizzle.team/) |
| **Payments** | [Stripe](https://stripe.com/) (Checkout, Webhooks, Refunds, Subscriptions, Customer Portal) |
| **Background Jobs** | [Inngest](https://www.inngest.com/) |
| **Email** | [React Email](https://react.email/) + [Mailtrap](https://mailtrap.io/) / [Resend](https://resend.com/) |
| **Testing** | [Vitest](https://vitest.dev/) |

---

## Architecture & Payment Flow

```mermaid
sequenceDiagram
    autonumber
    actor Customer
    participant API as Hono API
    participant DB as PostgreSQL (Drizzle)
    participant Stripe
    participant Inngest

    Customer->>API: POST /api/checkout
    API->>DB: Insert pending purchase
    API->>Stripe: Create Checkout Session
    API-->>Customer: Redirect URL (hosted Checkout)
    Customer->>Stripe: Complete payment
    Stripe-->>Customer: Redirect to /success (informational only)
    Stripe->>API: POST /api/webhooks/stripe (raw body)
    API->>DB: Verify signature + insert stripe_events & webhook_outbox
    API->>Inngest: Claim outbox lease & dispatch event
    Inngest->>Stripe: Retrieve session & verify paid status
    Inngest->>DB: Mark purchase paid + record side_effects
    Inngest-->>Customer: Send receipt email
```

1. **`POST /api/checkout`** creates a pending purchase in PostgreSQL and a Stripe Checkout Session.
2. **`GET /success?session_id=...`** renders a status page only—it never grants access.
3. **`POST /api/webhooks/stripe`** verifies the Stripe signature against the raw body, atomically stores the event ID and outbox payload, claims a 5-minute lease, and dispatches the event to Inngest.
4. **Scheduled Outbox Sweeper** runs every minute in Inngest to reclaim expired leases or pending rows (up to 50 per run), moving rows to `dead_letter` after 10 failed attempts.
5. **Inngest Workers** retrieve authoritative state from Stripe, update purchases/subscriptions, and send React Email notifications guarded by the `side_effects` ledger.
6. **`charge.refunded`** updates refund amounts monotonically; entitlement is revoked only on a cumulative full refund.
7. **`checkout.session.expired`** marks the purchase abandoned and sends a one-time recovery email only if the customer opted in during checkout.

---

## Quick Start

### Prerequisites

- [Bun](https://bun.sh/)
- [Docker](https://www.docker.com/) (for local PostgreSQL)
- [Stripe CLI](https://docs.stripe.com/stripe-cli)

### Setup

1. **Clone the repository**

   ```bash
   git clone https://github.com/siddik-web/saas-payment-lifecycle-lab.git
   cd saas-payment-lifecycle-lab
   ```

2. **Configure environment variables**

   ```bash
   cp .env.example .env
   ```

   Fill in your Stripe test-mode keys (`STRIPE_SECRET_KEY`), random secrets (`RECOVERY_TOKEN_SECRET`, `ADMIN_API_TOKEN`), and optional email provider credentials.

3. **Start PostgreSQL and install dependencies**

   ```bash
   docker compose up -d db
   bun install
   ```

4. **Create the local database schema**

   ```bash
   bun run db:push
   ```

   `db:push` is intended for local practice. For a release or deployment workflow, use reviewed Drizzle migrations (`bun run db:generate` and `bun run db:migrate`) rather than pushing schema changes directly. See [the deployment checklist](docs/DEPLOYMENT.md).

5. **Start the API and Inngest Dev Server** (in separate terminals)

   ```bash
   # Terminal 1: API server
   bun run dev

   # Terminal 2: Inngest Dev Server
   bun run inngest
   ```

6. **Forward Stripe webhooks locally** (in a third terminal)

   ```bash
   stripe listen --forward-to localhost:3000/api/webhooks/stripe
   ```

   Copy the printed webhook signing secret (`whsec_...`) into `STRIPE_WEBHOOK_SECRET` in `.env`.

7. **Seed the demo product and price**

   ```bash
   bun run seed
   ```

8. **Open the demo**

   Visit `http://localhost:3000` for the checkout demo, `http://localhost:3000/login` for passwordless customer sign-in, or run `bun run email:preview` to render sample HTML emails to `email-previews/`.

---

## Environment Configuration

See [.env.example](.env.example) for all supported variables. Never commit `.env`.

| Variable Group | Key Variables | Notes |
| --- | --- | --- |
| **App** | `PORT`, `APP_URL`, `NODE_ENV`, `RECOVERY_TOKEN_SECRET`, `ADMIN_API_TOKEN` | `RECOVERY_TOKEN_SECRET` must be 32+ chars and kept stable across deployments. |
| **Database** | `DATABASE_URL` | PostgreSQL connection string (matches `docker-compose.yml` by default). |
| **Stripe** | `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `STRIPE_PRICE_ID`, `STRIPE_SUBSCRIPTION_PRICE_ID` | Test mode only (`sk_test_...`). `STRIPE_SUBSCRIPTION_PRICE_ID` defines the Pro plan price. |
| **Inngest** | `INNGEST_EVENT_KEY`, `INNGEST_SIGNING_KEY` | Optional for local Inngest Dev Server; required in production. |
| **Email** | `MAILTRAP_SMTP_*` / `MAILTRAP_API_TOKEN`, `RESEND_API_KEY`, `EMAIL_FROM`, `ADMIN_EMAIL` | Supports Mailtrap (SMTP or HTTP API) for local testing and Resend as fallback/production. |

---

## Available Scripts

| Command | Description |
| --- | --- |
| `bun run dev` | Start the Hono API server in watch mode |
| `bun run start` | Start the Hono API server without watch mode |
| `bun run inngest` | Start the local Inngest Dev Server |
| `bun run seed` | Create or find the demo Stripe product and price |
| `bun run db:generate` | Generate Drizzle SQL migrations |
| `bun run db:migrate` | Apply Drizzle SQL migrations |
| `bun run db:push` | Push schema directly to PostgreSQL (local practice only) |
| `bun run test` | Run the Vitest test suite |
| `bun run test:watch` | Run Vitest in watch mode |
| `bun run typecheck` | Run TypeScript type checking (`tsc --noEmit`) |
| `bun run email:preview` | Render React Email previews into `email-previews/` |

---

## API Overview

<details>
<summary>View all HTTP endpoints</summary>

| Group | Method & Path | Description |
| --- | --- | --- |
| **Health & Metrics** | `GET /health`, `GET /health/live` | Liveness probes |
| | `GET /health/ready` | Database readiness probe |
| | `GET /metrics` | Admin-token-protected JSON metrics snapshot |
| **Checkout & Recovery** | `GET /` | Demo checkout UI |
| | `POST /api/checkout` | Create a pending purchase and Stripe Checkout Session |
| | `GET /success` | Informational post-checkout status page |
| | `GET /recover` | Validate signed 48-hour recovery token and create a new Checkout Session |
| | `GET /api/purchases/:id` | Authenticated purchase lookup (enforces ownership) |
| **Auth & Account** | `GET /login`, `GET /account` | Passwordless login and account UI |
| | `POST /api/auth/request-link` | Request a 15-minute one-time sign-in link |
| | `GET /api/auth/verify` | Verify login token and set revocable `HttpOnly` session cookie |
| | `POST /api/auth/logout` | Revoke current session |
| | `GET /api/account` | Return authenticated customer's purchases and subscriptions |
| **Subscriptions & Usage** | `POST /api/subscriptions/checkout` | Start a Pro subscription Checkout Session (`Idempotency-Key` required) |
| | `POST /api/billing/portal` | Create a Stripe Customer Portal session |
| | `GET /api/entitlements` | Return customer's current plan (`Free` or `Pro`) and feature flags |
| | `POST /api/usage/:featureKey/consume` | Atomically reserve 1 monthly usage unit |
| | `POST /api/features/advanced-exports/use` | Pro-gated feature endpoint |
| **Admin & Webhooks** | `POST /api/admin/refunds` | Issue partial or full Stripe refunds (`ADMIN_API_TOKEN` + `Idempotency-Key`) |
| | `POST /api/webhooks/stripe` | Receive, verify, and enqueue Stripe webhook events |

</details>

---

## Database Schema

Defined in [src/db/schema.ts](src/db/schema.ts) using Drizzle ORM:

- **Core Commerce**: `users`, `purchases`, `subscriptions`, `refund_audits`
- **Auth & Usage**: `login_tokens`, `auth_sessions`, `usage_counters`
- **Reliability & Idempotency**: `stripe_events`, `webhook_outbox`, `side_effects`

---

## Key Design Patterns

### Admin Refunds (`POST /api/admin/refunds`)

Requires `Authorization: Bearer <ADMIN_API_TOKEN>` and an `Idempotency-Key` header (8–255 characters). Requests are reserved under a purchase-row lock in `refund_audits` before calling Stripe, preventing concurrent over-refunds. Omit `amount` to refund the remaining balance.

```bash
curl -X POST http://localhost:3000/api/admin/refunds \
  -H "Authorization: Bearer $ADMIN_API_TOKEN" \
  -H "Idempotency-Key: refund-purchase-123-1" \
  -H "Content-Type: application/json" \
  -d '{"purchaseId":"purchase-123","amount":500,"reason":"Customer request"}'
```

### Customer Accounts, Subscriptions & Entitlements

See [docs/CUSTOMER-ACCOUNTS.md](docs/CUSTOMER-ACCOUNTS.md) for full setup and testing steps.

- **Subscriptions**: Webhook events trigger an Inngest job that fetches the latest Stripe subscription state rather than trusting stale payloads.
- **Entitlements**: Read directly from PostgreSQL on each request to ensure prompt revocation on cancellation or failed invoices. Pro requires `active` or `trialing` status, matching `STRIPE_SUBSCRIPTION_PRICE_ID`, and an unexpired paid-through period.
- **Usage Metering**: Uses UTC calendar months and a conditional PostgreSQL upsert (`3` Free / `1,000` Pro units/month) so concurrent requests cannot exceed the quota.

### Abandoned Checkout Recovery

The checkout form includes an unchecked, optional consent checkbox (`recoveryConsent` defaults to `false`). Expired sessions trigger a single reminder only when consent is `true`. Recovery tokens are HMAC-signed, expire after 48 hours, are stored as hashes, and are consumed once a new Checkout Session is attached.

---

## Webhook Events

Configure these events in Stripe test mode (or via `stripe listen`):

- `checkout.session.completed`
- `checkout.session.expired`
- `charge.refunded`
- `customer.subscription.created`
- `customer.subscription.updated`
- `customer.subscription.deleted`
- `invoice.payment_succeeded`
- `invoice.payment_failed`

---

## Security Considerations

- Keep `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `RECOVERY_TOKEN_SECRET`, and `ADMIN_API_TOKEN` strictly server-side.
- Always verify webhook signatures against the unmodified raw request body.
- Never grant access based on client redirects or query parameters.
- Use Stripe idempotency keys and PostgreSQL unique constraints as defense-in-depth.
- Replace the shared `ADMIN_API_TOKEN` and process-local rate limiter/metrics with proper IAM and shared infrastructure before production deployment.

---

## Documentation & Exercises

- [docs/ROADMAP.md](docs/ROADMAP.md) — Product direction and M11–M20 implementation roadmap
- [docs/EXERCISES.md](docs/EXERCISES.md) — Milestone checklist and suggested practice tasks
- [docs/CUSTOMER-ACCOUNTS.md](docs/CUSTOMER-ACCOUNTS.md) — Customer accounts, magic-link auth, and subscriptions guide
- [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) — Production deployment checklist
- **Inspiration**: [How to Build a Complete SaaS Payment Flow with Stripe, Webhooks, and Email Notifications](https://www.freecodecamp.org/news/saas-payment-flow-stripe-webhooks-email/) *(independent learning implementation, not a copy of the article's production app)*

---

## Contributing

Contributions, bug reports, documentation fixes, and thoughtful design discussions are welcome. For substantial changes, open an issue first so the scope and approach can be discussed before implementation.

1. Fork the repository and create a focused feature branch (`git checkout -b feat/my-improvement`).
2. Keep changes small and explain any security, schema, or payment-lifecycle implications.
3. Install dependencies and run the checks:
   ```bash
   bun install --frozen-lockfile
   bun run typecheck
   bun run test
   ```
4. Include or update tests and documentation when behavior, configuration, or API contracts change.
5. Open a pull request describing the motivation, implementation, verification performed, and any follow-up work. Never include secrets, live payment credentials, or real customer data.

---

## License

This project is licensed under the [MIT License](LICENSE).
