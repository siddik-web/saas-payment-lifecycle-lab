import { pool } from "../db";

type Bucket = { count: number; resetAt: number };
const localBuckets = new Map<string, Bucket>();

export type RateLimitResult = {
  allowed: boolean;
  count: number;
  resetAt: number;
};

async function consumeSharedBucket(key: string, limit: number, windowMs: number): Promise<RateLimitResult> {
  const resetAt = new Date(Date.now() + windowMs);
  const result = await pool.query<{ count: number; reset_at: Date | string }>(
    `INSERT INTO rate_limit_buckets (bucket_key, count, reset_at)
     VALUES ($1, 1, $2)
     ON CONFLICT (bucket_key) DO UPDATE SET
       count = CASE
         WHEN rate_limit_buckets.reset_at <= NOW() THEN 1
         ELSE rate_limit_buckets.count + 1
       END,
       reset_at = CASE
         WHEN rate_limit_buckets.reset_at <= NOW() THEN EXCLUDED.reset_at
         ELSE rate_limit_buckets.reset_at
       END
     RETURNING count, reset_at`,
    [key, resetAt],
  );
  const row = result.rows[0];
  if (!row) throw new Error("Rate limiter did not return a bucket");
  const bucketResetAt = row.reset_at instanceof Date ? row.reset_at.getTime() : Date.parse(row.reset_at);
  return { allowed: row.count <= limit, count: row.count, resetAt: bucketResetAt };
}

function consumeLocalBucket(key: string, limit: number, windowMs: number): RateLimitResult {
  const now = Date.now();
  let bucket = localBuckets.get(key);
  if (!bucket || bucket.resetAt <= now) {
    bucket = { count: 0, resetAt: now + windowMs };
    localBuckets.set(key, bucket);
  }
  bucket.count += 1;
  if (localBuckets.size > 10_000) {
    for (const [bucketKey, value] of localBuckets) if (value.resetAt <= now) localBuckets.delete(bucketKey);
  }
  return { allowed: bucket.count <= limit, count: bucket.count, resetAt: bucket.resetAt };
}

/**
 * Atomically increments a shared PostgreSQL bucket. Local fallback is deliberately
 * limited to non-production environments; production fails closed on DB errors.
 */
export async function consumeRateLimit(key: string, limit: number, windowMs: number): Promise<RateLimitResult> {
  try {
    return await consumeSharedBucket(key, limit, windowMs);
  } catch (error) {
    if (process.env.NODE_ENV === "production") throw error;
    return consumeLocalBucket(key, limit, windowMs);
  }
}

export function rateLimit(options: { limit: number; windowMs: number; prefix: string }) {
  return async (c: any, next: () => Promise<void>) => {
    // Forwarded IP headers are trustworthy only behind a proxy that overwrites them.
    const forwarded = c.req.header("x-forwarded-for")?.split(",")[0]?.trim();
    const ip = forwarded || c.req.header("x-real-ip") || "unknown";
    let bucket: RateLimitResult;
    try {
      bucket = await consumeRateLimit(`${options.prefix}:ip:${ip}`, options.limit, options.windowMs);
    } catch {
      // Do not silently disable abuse controls when the shared store is unavailable.
      return c.json({ error: "Rate limiting temporarily unavailable" }, 503);
    }
    const now = Date.now();
    c.header("RateLimit-Limit", String(options.limit));
    c.header("RateLimit-Remaining", String(Math.max(0, options.limit - bucket.count)));
    c.header("RateLimit-Reset", String(Math.ceil(bucket.resetAt / 1000)));
    if (!bucket.allowed) {
      c.header("Retry-After", String(Math.max(1, Math.ceil((bucket.resetAt - now) / 1000))));
      return c.json({ error: "Too many requests" }, 429);
    }
    await next();
  };
}
