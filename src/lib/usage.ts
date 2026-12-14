import { and, eq, sql } from "drizzle-orm";
import type { db } from "../db";
import { usageCounters } from "../db/schema";
import { utcMonthStart } from "./entitlements";

type Database = typeof db;

export async function consumeUsage(database: Database, userId: string, featureKey: string, limit: number, now = new Date()) {
  const periodStart = utcMonthStart(now);
  if (!Number.isSafeInteger(limit) || limit < 0) throw new Error("Usage limit must be a non-negative safe integer");
  if (limit === 0) return { allowed: false, used: 0, limit, periodStart };
  const [counter] = await database.insert(usageCounters).values({
    id: crypto.randomUUID(), userId, featureKey, periodStart, used: 1, updatedAt: now,
  }).onConflictDoUpdate({
    target: [usageCounters.userId, usageCounters.featureKey, usageCounters.periodStart],
    set: { used: sql`${usageCounters.used} + 1`, updatedAt: now },
    setWhere: sql`${usageCounters.used} < ${limit}`,
  }).returning({ used: usageCounters.used });
  if (!counter) {
    const [current] = await database.select({ used: usageCounters.used }).from(usageCounters)
      .where(and(eq(usageCounters.userId, userId), eq(usageCounters.featureKey, featureKey), eq(usageCounters.periodStart, periodStart))).limit(1);
    return { allowed: false, used: current?.used ?? 0, limit, periodStart };
  }
  return { allowed: true, used: counter.used, limit, periodStart };
}