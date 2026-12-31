# Production deployment checklist

This is still a learning project. Use Stripe test mode and synthetic customer data until the security and operational items below are completed.

## Runtime

- Run the API as a non-root user behind a TLS-terminating reverse proxy.
- Set `NODE_ENV=production`, `APP_URL` to the public HTTPS origin, and `PORT` to the internal listener.
- Configure managed PostgreSQL with backups, point-in-time recovery, connection limits, and TLS.
- Keep Stripe, Resend, Inngest, recovery, and admin credentials in a secret manager. Never bake them into images or commit `.env`.
- Keep `RECOVERY_TOKEN_SECRET` stable across deployments so existing signed recovery links remain valid.
- Apply reviewed Drizzle migrations during a release job. `db:push` is for local practice, not production schema management.
- Run the API and Inngest worker as supervised processes. Configure graceful shutdown and verify the database pool closes on termination before using this as a production service.

## Reverse proxy and request identity

The app accepts a caller-supplied `X-Request-ID` only when it contains 1–128 safe characters; otherwise it generates a UUID. The proxy should overwrite incoming `X-Request-ID` and `X-Forwarded-For` headers rather than trusting arbitrary client values. Rate limiting uses the first forwarded IP, so it is only meaningful when the app is reachable through a trusted proxy that sanitizes forwarding headers.

## Rate limiting and CSRF

Checkout is limited to 10 requests per minute per IP, recovery to 20, and admin refunds to 10. Customer auth, account, billing, subscription, feature, and usage routes also have per-IP limits. Buckets are atomically incremented in PostgreSQL, so limits are shared across application replicas. A process-local fallback is available only outside production when the database is unavailable; production requests fail closed with 503 rather than bypassing abuse controls. The limiter trusts the first `X-Forwarded-For` value, so the application must sit behind a trusted proxy that overwrites forwarding headers; do not expose the app directly to the internet. Expired shared buckets are removed by the daily auth-record cleanup job. Magic-link requests are additionally limited to 3 per normalized email address per 15 minutes; only a SHA-256 digest of the address is stored in the limiter key.

Customer accounts use an HttpOnly, SameSite=Lax session cookie (Secure in production). State-changing customer routes that receive this session cookie now require an exact `Origin` match with the configured `APP_URL`; missing, opaque (`null`), malformed, and cross-origin values are rejected with 403. This protects logout, subscription checkout, billing portal, feature, and usage mutations against cross-site browser requests. Requests without the customer session cookie continue to normal route authentication and validation. Browser clients must use the configured application origin. This Origin check is an additional CSRF defense, not a substitute for reviewing cookie policy and deployment configuration.

An Inngest job runs daily at 03:17 UTC to delete expired or consumed login tokens and expired or revoked customer sessions. Verify the scheduled function is registered and executing in the Inngest dashboard.

The shared admin bearer token is a learning guard; use a proper identity provider, role checks, token rotation, and private network controls for production.

## Health and monitoring

- `GET /health/live`: process liveness; no dependency checks.
- `GET /health/ready`: database readiness; returns 503 when PostgreSQL is unavailable.
- `GET /metrics`: authenticated JSON snapshot of process uptime and HTTP counters. Supply `Authorization: Bearer $ADMIN_API_TOKEN`.
- Logs are one JSON object per line and include timestamp, level, service, request ID (for HTTP requests), method, path, status, and duration.
- Forward logs to a centralized log service. Alert on 5xx rate, readiness failures, Stripe reconciliation failures/orphaned payments, dead-letter outbox rows, and sustained webhook dispatch failures.

The metrics snapshot is process-local and resets on restart. Use a Prometheus/OpenTelemetry exporter and durable monitoring backend before operating multiple replicas.

## Stripe reconciliation

An Inngest cron runs every 15 minutes. It checks up to 100 old pending local purchases with Stripe Checkout Session IDs and re-queues completion for sessions Stripe reports as paid. It also scans up to 100 Stripe Checkout Sessions from the last 24 hours and emits an error log when a paid session's metadata points to a missing local purchase.

Reconciliation is a safety net, not a replacement for signed webhooks. Review `stripe_payment_missing_local_purchase` alerts manually; the app intentionally does not fabricate purchase rows or grant access for unknown records.

## Release verification

1. Run `bun install --frozen-lockfile`, `bun run typecheck`, and `bun run test`.
2. Apply migrations to a clean staging database and verify `/health/ready`.
3. Exercise checkout, successful/failed webhooks, partial/full refunds, recovery consent, and duplicate event delivery using Stripe test mode.
4. Verify the Inngest endpoint and scheduled reconciliation job are registered.
5. Confirm logs contain request IDs and that alerts fire for a deliberately missing local purchase in staging.
6. Verify backup restoration and secret rotation procedures before any live-mode use.
