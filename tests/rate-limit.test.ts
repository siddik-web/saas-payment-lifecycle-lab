import { describe, expect, it } from "vitest";
import { Hono } from "hono";
import { rateLimit } from "../src/lib/rate-limit";

describe("rateLimit", () => {
  it("blocks requests after the configured window budget", async () => {
    const app = new Hono();
    app.use("*", rateLimit({ prefix: "test", limit: 2, windowMs: 60_000 }));
    app.get("/", (c) => c.json({ ok: true }));

    const first = await app.request("/", { headers: { "x-forwarded-for": "192.0.2.10" } });
    const second = await app.request("/", { headers: { "x-forwarded-for": "192.0.2.10" } });
    const third = await app.request("/", { headers: { "x-forwarded-for": "192.0.2.10" } });

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(third.status).toBe(429);
    expect(third.headers.get("retry-after")).toBeTruthy();
  });

  it("isolates buckets by client address", async () => {
    const app = new Hono();
    app.use("*", rateLimit({ prefix: "test-isolation", limit: 1, windowMs: 60_000 }));
    app.get("/", (c) => c.text("ok"));

    expect((await app.request("/", { headers: { "x-forwarded-for": "192.0.2.11" } })).status).toBe(200);
    expect((await app.request("/", { headers: { "x-forwarded-for": "192.0.2.12" } })).status).toBe(200);
  });
});
