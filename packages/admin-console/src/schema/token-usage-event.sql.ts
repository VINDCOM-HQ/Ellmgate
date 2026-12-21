import { sql } from "drizzle-orm"
import { pgTable, uuid, varchar, integer, bigint, timestamp, index, jsonb } from "drizzle-orm/pg-core"
import { tenantTable } from "./tenant.sql"
import { userTable } from "./user.sql"
import { agentRegistrationTable } from "./agent-registration.sql"
import { departmentTable } from "./department.sql"
import { userDepartmentMembershipTable } from "./user-department-membership.sql"

export const tokenUsageEventTable = pgTable(
  "token_usage_event",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenantTable.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => userTable.id, { onDelete: "cascade" }),
    agentId: uuid("agent_id").references(() => agentRegistrationTable.id, { onDelete: "set null" }),
    departmentId: uuid("department_id").references(() => departmentTable.id, { onDelete: "set null" }),
    costCentre: varchar("cost_centre", { length: 64 }),
    membershipId: uuid("membership_id").references(() => userDepartmentMembershipTable.id, { onDelete: "set null" }),
    sessionId: varchar("session_id", { length: 255 }),
    usageSource: varchar("usage_source", { length: 32 }),
    personaName: varchar("persona_name", { length: 128 }),
    traceId: varchar("trace_id", { length: 255 }),
    idempotencyKey: varchar("idempotency_key", { length: 255 }),
    model: varchar("model", { length: 255 }).notNull(),
    provider: varchar("provider", { length: 128 }).notNull(),
    inputTokens: integer("input_tokens").notNull().default(0),
    outputTokens: integer("output_tokens").notNull().default(0),
    reasoningTokens: integer("reasoning_tokens").notNull().default(0),
    cacheReadTokens: integer("cache_read_tokens").notNull().default(0),
    cacheWriteTokens: integer("cache_write_tokens").notNull().default(0),
    costMicroCents: bigint("cost_micro_cents", { mode: "number" }).notNull().default(0),
    pricingStatus: varchar("pricing_status", { length: 16 }).notNull().default("unpriced"),
    pricingSource: varchar("pricing_source", { length: 32 }).notNull().default("none"),
    pricingAsOf: timestamp("pricing_as_of", { withTimezone: true }),
    pricingRates: jsonb("pricing_rates").$type<Record<string, number> | null>(),
    currency: varchar("currency", { length: 3 }).notNull().default("USD"),
    measurementSource: varchar("measurement_source", { length: 16 }).notNull().default("unavailable"),
    reservationId: uuid("reservation_id"),
    occurredAt: timestamp("occurred_at", { withTimezone: true }),
    latencyMs: integer("latency_ms"),
    eventTime: timestamp("event_time", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("token_usage_event_tenant_time_idx").on(table.tenantId, table.eventTime),
    index("token_usage_event_tenant_user_time_idx").on(table.tenantId, table.userId, table.eventTime),
    index("token_usage_event_tenant_session_idx").on(table.tenantId, table.sessionId),
    index("token_usage_event_tenant_source_idx").on(table.tenantId, table.usageSource),
    index("token_usage_event_tenant_trace_idx").on(table.tenantId, table.traceId),
    index("token_usage_event_tenant_idempotency_idx")
      .on(table.tenantId, table.idempotencyKey)
      .where(sql`${table.idempotencyKey} IS NOT NULL`),
  ],
)
