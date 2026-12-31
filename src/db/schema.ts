import {
  boolean,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  varchar,
} from "drizzle-orm/pg-core";

export const rateLimitBuckets = pgTable("rate_limit_buckets", {
  key: text("bucket_key").primaryKey(),
  count: integer("count").notNull(),
  resetAt: timestamp("reset_at").notNull(),
});

export const users = pgTable("users", {
  id: text("id").primaryKey(),
  email: varchar("email", { length: 255 }).notNull().unique(),
  name: text("name"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const purchases = pgTable("purchases", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull().references(() => users.id),
  email: varchar("email", { length: 255 }).notNull(),
  stripeCheckoutSessionId: text("stripe_checkout_session_id").unique(),
  stripeCustomerId: text("stripe_customer_id"),
  stripePaymentIntentId: text("stripe_payment_intent_id"),
  stripePriceId: text("stripe_price_id").notNull(),
  status: varchar("status", { length: 32 }).notNull().default("pending"),
  amount: integer("amount").notNull().default(0),
  amountRefunded: integer("amount_refunded").notNull().default(0),
  currency: varchar("currency", { length: 3 }).notNull().default("usd"),
  accessGranted: boolean("access_granted").notNull().default(false),
  recoveryConsent: boolean("recovery_consent").notNull().default(false),
  recoveryTokenHash: text("recovery_token_hash"),
  recoveryTokenExpiresAt: timestamp("recovery_token_expires_at"),
  purchasedAt: timestamp("purchased_at"),
  expiresAt: timestamp("expires_at"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, (table) => ({
  paymentIntentUnique: uniqueIndex("purchases_payment_intent_unique").on(table.stripePaymentIntentId),
}));

export const loginTokens = pgTable("login_tokens", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull().references(() => users.id),
  tokenHash: text("token_hash").notNull().unique(),
  expiresAt: timestamp("expires_at").notNull(),
  consumedAt: timestamp("consumed_at"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const authSessions = pgTable("auth_sessions", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull().references(() => users.id),
  tokenHash: text("token_hash").notNull().unique(),
  expiresAt: timestamp("expires_at").notNull(),
  revokedAt: timestamp("revoked_at"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const subscriptions = pgTable("subscriptions", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull().references(() => users.id),
  stripeSubscriptionId: text("stripe_subscription_id").notNull().unique(),
  stripeCustomerId: text("stripe_customer_id").notNull(),
  stripePriceId: text("stripe_price_id").notNull(),
  status: varchar("status", { length: 32 }).notNull(),
  currentPeriodEnd: timestamp("current_period_end"),
  cancelAtPeriodEnd: boolean("cancel_at_period_end").notNull().default(false),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export const stripeEvents = pgTable("stripe_events", {
  id: text("id").primaryKey(),
  type: text("type").notNull(),
  processedAt: timestamp("processed_at").notNull().defaultNow(),
});


export const webhookOutbox = pgTable("webhook_outbox", {
  id: text("id").primaryKey(),
  stripeEventId: text("stripe_event_id").notNull().unique().references(() => stripeEvents.id),
  eventType: text("event_type").notNull(),
  payload: jsonb("payload").$type<Record<string, unknown>>().notNull(),
  status: varchar("status", { length: 16 }).notNull().default("pending"),
  lockedAt: timestamp("locked_at"),
  attempts: integer("attempts").notNull().default(0),
  dispatchedAt: timestamp("dispatched_at"),
  lastError: text("last_error"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});


export const sideEffects = pgTable("side_effects", {
  id: text("id").primaryKey(),
  idempotencyKey: text("idempotency_key").notNull().unique(),
  kind: varchar("kind", { length: 64 }).notNull(),
  status: varchar("status", { length: 16 }).notNull().default("processing"),
  lockedAt: timestamp("locked_at"),
  attempts: integer("attempts").notNull().default(1),
  completedAt: timestamp("completed_at"),
  lastError: text("last_error"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const refundAudits = pgTable("refund_audits", {
  id: text("id").primaryKey(),
  purchaseId: text("purchase_id").notNull().references(() => purchases.id),
  idempotencyKey: varchar("idempotency_key", { length: 255 }).notNull().unique(),
  stripeRefundId: text("stripe_refund_id").unique(),
  amount: integer("amount").notNull(),
  currency: varchar("currency", { length: 3 }).notNull(),
  status: varchar("status", { length: 16 }).notNull().default("pending"),
  actor: varchar("actor", { length: 128 }).notNull(),
  reason: text("reason"),
  lastError: text("last_error"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export type User = typeof users.$inferSelect;
export type Purchase = typeof purchases.$inferSelect;
export type Subscription = typeof subscriptions.$inferSelect;


export const usageCounters = pgTable("usage_counters", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull().references(() => users.id),
  featureKey: varchar("feature_key", { length: 64 }).notNull(),
  periodStart: timestamp("period_start").notNull(),
  used: integer("used").notNull().default(0),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, (table) => ({
  userFeaturePeriodUnique: uniqueIndex("usage_counters_user_feature_period_unique").on(table.userId, table.featureKey, table.periodStart),
}));
