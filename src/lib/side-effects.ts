import { and, eq, lt, or, sql } from "drizzle-orm";
import type { db } from "../db";
import { sideEffects } from "../db/schema";

type PaymentDb = typeof db;
const LEASE_MS = 10 * 60 * 1000;

export type SideEffectResult =
  | { status: "completed"; replayed: boolean }
  | { status: "in_progress" };

/**
 * Durable idempotency guard for externally visible work (email, provisioning,
 * etc.). A unique key prevents concurrent retries from executing the effect.
 * Stale processing leases can be reclaimed after a worker crash.
 */
export async function runIdempotentSideEffect(
  database: PaymentDb,
  idempotencyKey: string,
  kind: string,
  perform: () => Promise<void>,
  now = new Date(),
): Promise<SideEffectResult> {
  const [inserted] = await database.insert(sideEffects).values({
    id: crypto.randomUUID(),
    idempotencyKey,
    kind,
    status: "processing",
    lockedAt: now,
    attempts: 1,
  }).onConflictDoNothing().returning({ id: sideEffects.id });

  let claimed = Boolean(inserted);
  if (!claimed) {
    const staleBefore = new Date(now.getTime() - LEASE_MS);
    const [reclaimed] = await database.update(sideEffects).set({
      status: "processing",
      lockedAt: now,
      attempts: sql`${sideEffects.attempts} + 1`,
      lastError: null,
    }).where(and(
      eq(sideEffects.idempotencyKey, idempotencyKey),
      or(
        eq(sideEffects.status, "failed"),
        and(eq(sideEffects.status, "processing"), lt(sideEffects.lockedAt, staleBefore)),
      ),
    )).returning({ id: sideEffects.id });
    claimed = Boolean(reclaimed);
  }

  if (!claimed) {
    const existing = await database.query.sideEffects.findFirst({
      where: eq(sideEffects.idempotencyKey, idempotencyKey),
    });
    return existing?.status === "completed"
      ? { status: "completed", replayed: true }
      : { status: "in_progress" };
  }

  try {
    await perform();
    await database.update(sideEffects).set({
      status: "completed",
      lockedAt: null,
      completedAt: new Date(),
      lastError: null,
    }).where(and(
      eq(sideEffects.idempotencyKey, idempotencyKey),
      eq(sideEffects.status, "processing"),
      eq(sideEffects.lockedAt, now),
    ));
    return { status: "completed", replayed: false };
  } catch (error) {
    await database.update(sideEffects).set({
      status: "failed",
      lockedAt: null,
      lastError: error instanceof Error ? error.message.slice(0, 1000) : "Unknown side-effect error",
    }).where(and(
      eq(sideEffects.idempotencyKey, idempotencyKey),
      eq(sideEffects.status, "processing"),
      eq(sideEffects.lockedAt, now),
    ));
    throw error;
  }
}
