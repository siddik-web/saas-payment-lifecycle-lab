# Product & Implementation Roadmap

## Product direction

Evolve SaaS Payment Lifecycle Lab in stages into a reusable billing foundation for RocksCoder products, then a WordPress plugin licensing service, shared billing for multiple first-party SaaS products, and only after those stages a commercial multi-tenant billing platform.

This roadmap is intentionally incremental. Do not build multi-tenancy, a public dashboard, or extra payment providers before the single-application lifecycle is verified and secure.

## Product principles

- Keep provider-specific details behind internal payment-provider interfaces.
- Treat verified provider webhooks and reconciled provider state as the authority for payment state.
- Keep entitlements separate from payment-provider records.
- Make all externally retried operations idempotent.
- Preserve an auditable history for payment, subscription, refund, license, and access changes.
- Do not store card data.
- Use synthetic data and provider sandbox/test modes until the relevant release gate is passed.
- Do not promise support for a provider or country until merchant eligibility, payout, tax, and compliance requirements have been verified.

## Milestones

### M11 — Production hardening and lifecycle verification

**Goal:** Close the known security and operational gaps in the existing single-application Stripe implementation.

Scope:
- Add and test Origin/CSRF protections for browser-facing mutations using cookie sessions.
- Review session cookie flags, session expiry, revocation, and expired-session cleanup.
- Replace process-local rate limiting with a shared limiter before multi-instance deployment; keep a local development fallback.
- Add or verify clean-database migration workflow and database integration coverage.
- Exercise subscription activation, renewal/payment success, payment failure, cancellation, and refund paths using Stripe test mode.
- Verify webhook retries, duplicate delivery, reconciliation, and recovery behavior.
- Document trusted-proxy requirements, secrets, backup/restore, alerting, and staging release steps.

Acceptance:
- CI passes frozen dependency install, typecheck, unit tests, and database integration tests.
- A clean database can be migrated from committed migrations.
- Security tests cover Origin/CSRF, session boundaries, rate limiting behavior, and admin authorization.
- Stripe test-mode lifecycle scenarios are recorded with reproducible steps.
- Deployment documentation clearly distinguishes verified controls from deployment-specific responsibilities.

### M12 — Payment provider abstraction

**Goal:** Separate billing domain logic from Stripe-specific SDK calls without breaking the current Stripe implementation.

Scope:
- Define provider-neutral contracts for checkout, customer references, subscriptions, refunds, webhook verification/normalization, and portal links.
- Define canonical internal payment and subscription event types.
- Keep provider IDs and raw webhook payloads for audit/debugging while preventing provider-specific fields from leaking into domain services.
- Move Stripe behind the adapter and retain current behavior.
- Add contract tests and Stripe adapter regression tests.

Acceptance:
- Existing Stripe test-mode flows pass through the adapter.
- Domain services do not import Stripe SDK types directly.
- Duplicate webhook delivery and idempotency semantics remain unchanged.

### M13 — Paddle provider integration

**Goal:** Add Paddle as a second provider using the provider abstraction.

Scope:
- Verify Paddle merchant eligibility, product model, supported checkout/subscription capabilities, payout setup, and applicable tax/compliance requirements before implementation.
- Implement Paddle checkout, webhook signature verification, event normalization, subscription lifecycle sync, refunds where supported, and customer self-service links.
- Map Paddle product/price identifiers to internal catalog and entitlement policies.
- Add sandbox end-to-end tests and operational documentation.

Acceptance:
- Paddle sandbox purchase, renewal, failed payment, cancellation, and refund scenarios are tested where supported.
- Provider event replay and duplicate delivery are safe.
- No Paddle-specific assumptions are required in entitlement or license domain logic.

### M14 — License management core

**Goal:** Add software license lifecycle management independent of WordPress.

Scope:
- License issuance linked to an internal purchase/subscription entitlement.
- Cryptographically strong, one-time-display license keys; store only secure hashes where feasible.
- Activation/deactivation, activation limits, domain/application identifiers, status, expiry, and audit history.
- Validation endpoint with authentication, rate limits, and abuse controls.
- Graceful handling of renewals, cancellations, refunds, chargebacks, and provider event delays.

Acceptance:
- License lifecycle is covered by unit and database integration tests.
- Replayed activation/deactivation requests are idempotent.
- Revocation and expiry rules are explicit and documented.

### M15 — WordPress licensing integration

**Goal:** Connect a WordPress plugin to the license service.

Scope:
- Build a small reusable WordPress PHP client/library using WordPress HTTP APIs.
- Add plugin settings for license activation and deactivation.
- Validate licenses server-side; never embed private billing secrets in plugin ZIPs.
- Define safe caching/offline grace behavior and periodic revalidation.
- Add compatibility, timeout, error, and privacy tests.

Acceptance:
- A sample plugin can activate, validate, deactivate, and display license status.
- No secret credentials are shipped to WordPress clients.
- Network failure does not accidentally grant permanent Pro access.

### M16 — RocksCoder customer billing experience

**Goal:** Provide a usable customer-facing billing and license experience.

Scope:
- Account overview, purchases, subscriptions, invoices/receipts where provider data permits, licenses, activations, and cancellation/self-service links.
- Admin support views and auditable manual actions.
- Clear transactional email templates and customer support workflows.
- Accessibility, responsive design, and privacy/data-retention review.

Acceptance:
- A customer can understand and manage their purchase/subscription/license without staff intervention for normal cases.
- Sensitive admin actions require role-based authorization and audit logging.

### M17 — First-party SaaS integrations

**Goal:** Reuse the billing engine across selected RocksCoder applications.

Scope:
- Define application/product registration and internal API authentication.
- Add per-product plan/feature/usage configuration.
- Integrate one pilot SaaS first, then subsequent products after the pilot is stable.
- Add usage reporting and entitlement synchronization contracts.

Acceptance:
- Two separate first-party applications can use the same billing backend without sharing customer data or entitlements accidentally.
- Each integration has isolated credentials, product configuration, and tests.

### M18 — Multi-tenant foundation

**Goal:** Support independent external organizations safely.

Scope:
- Tenant and organization model, membership, roles, and tenant-scoped authorization.
- Tenant-specific product catalog, provider configuration, branding, webhooks, and audit boundaries.
- Data isolation tests and tenant-aware operational tooling.
- Billing ownership and platform-vs-tenant responsibility model.

Acceptance:
- Cross-tenant access tests prove isolation for every tenant-owned resource.
- Tenant onboarding, suspension, export, and deletion workflows are documented.
- Security review is completed before external tenants are admitted.

### M19 — Commercial billing platform

**Goal:** Package the infrastructure as a developer-facing service only after internal validation.

Scope:
- Developer onboarding, API keys, docs, SDK/examples, sandbox, webhook delivery dashboard, retries, logs, and support tooling.
- Usage/plan limits for platform customers.
- SLA/incident process, privacy terms, data retention, security review, and pricing model.
- Explicitly document provider availability and merchant eligibility constraints.

Acceptance:
- External developer can integrate from documentation without bespoke assistance.
- Operational support and incident response are ready.
- Commercial/legal readiness is reviewed before public launch.

### M20 — Launch and ongoing operations

**Goal:** Release with controlled onboarding and measurable reliability.

Scope:
- Private beta, feedback loop, migration/versioning policy, monitoring, backups, restore drills, security response, and release automation.
- Public launch only after reliability and support gates are met.

Acceptance:
- Restore and incident drills are completed.
- Key payment, webhook, entitlement, and license metrics have alerts and runbooks.
- Release and rollback procedures are repeatable.

## Recommended execution order

1. Complete M11 before adding another provider.
2. Implement M12 and preserve Stripe as the first adapter.
3. Implement M13 Paddle sandbox support after confirming merchant and product eligibility.
4. Build M14/M15 to solve the immediate RocksCoder premium plugin use case.
5. Build M16/M17 based on real internal usage.
6. Build M18/M19 only when there is evidence of external demand.

## Out of scope until later

- Live payment processing before provider-specific launch gates.
- Public multi-tenant access before tenant isolation and security review.
- Metered invoicing or automatic per-unit charges until pricing and provider support are explicitly designed.
- Broad tax automation or legal/compliance claims without specialist review.
- Replacing existing working Stripe behavior merely to achieve abstraction.

## Current first task

Start with M11. Audit the actual cookie-authenticated account routes and mutation endpoints, reconcile the README and deployment checklist with the implementation, then add targeted security and lifecycle tests. Do not enable live keys or production customer data during this work.
