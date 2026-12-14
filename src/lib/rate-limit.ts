type Bucket = { count: number; resetAt: number };
const buckets = new Map<string, Bucket>();

export function rateLimit(options: { limit: number; windowMs: number; prefix: string }) {
  return async (c: any, next: () => Promise<void>) => {
    const now = Date.now();
    // Trust forwarded IP headers only when the deployment proxy overwrites them.
    const forwarded = c.req.header("x-forwarded-for")?.split(",")[0]?.trim();
    const ip = forwarded || c.req.header("x-real-ip") || "unknown";
    const key = options.prefix + ":" + ip;
    let bucket = buckets.get(key);
    if (!bucket || bucket.resetAt <= now) {
      bucket = { count: 0, resetAt: now + options.windowMs };
      buckets.set(key, bucket);
    }
    bucket.count += 1;
    c.header("RateLimit-Limit", String(options.limit));
    c.header("RateLimit-Remaining", String(Math.max(0, options.limit - bucket.count)));
    c.header("RateLimit-Reset", String(Math.ceil(bucket.resetAt / 1000)));
    if (bucket.count > options.limit) {
      c.header("Retry-After", String(Math.max(1, Math.ceil((bucket.resetAt - now) / 1000))));
      return c.json({ error: "Too many requests" }, 429);
    }
    // Opportunistic cleanup keeps the map bounded in a single-process deployment.
    if (buckets.size > 10_000) {
      for (const [bucketKey, value] of buckets) if (value.resetAt <= now) buckets.delete(bucketKey);
    }
    await next();
  };
}
