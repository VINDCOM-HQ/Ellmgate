import {
  bigint,
  boolean,
  index,
  jsonb,
  numeric,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from "drizzle-orm/pg-core"
import { sql } from "drizzle-orm"
import { integrationAccessKeyTable } from "./integration-access-key.sql"
import { tenantTable } from "./tenant.sql"
import { userTable } from "./user.sql"

export const gatewayBudgetReservationTable = pgTable(
  "gateway_budget_reservation",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenantTable.id, { onDelete: "cascade" }),
    integrationAccessKeyId: uuid("integration_access_key_id").references(() => integrationAccessKeyTable.id, {
      onDelete: "cascade",
    }),
    userId: uuid("user_id").references(() => userTable.id, { onDelete: "cascade" }),
    roleIds: uuid("role_ids")
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    departmentIds: uuid("department_ids")
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    idempotencyKey: varchar("idempotency_key", { length: 128 }).notNull(),
    provider: varchar("provider", { length: 128 }).notNull(),
    model: varchar("model", { length: 256 }).notNull(),
    status: text("status").notNull().$type<"reserved" | "settled">().default("reserved"),
    reservedInputTokens: bigint("reserved_input_tokens", { mode: "number" }),
    reservedOutputTokens: bigint("reserved_output_tokens", { mode: "number" }),
    reservedCostMicroCents: bigint("reserved_cost_micro_cents", { mode: "number" }),
    requiresOutputBound: boolean("requires_output_bound").notNull().default(false),
    actualInputTokens: bigint("actual_input_tokens", { mode: "number" }),
    actualOutputTokens: bigint("actual_output_tokens", { mode: "number" }),
    actualCostMicroCents: bigint("actual_cost_micro_cents", { mode: "number" }),
    inputUsdPerMillion: numeric("input_usd_per_million"),
    outputUsdPerMillion: numeric("output_usd_per_million"),
    pricingRates: jsonb("pricing_rates").$type<Record<string, number> | null>(),
    pricingSource: varchar("pricing_source", { length: 32 })
      .notNull()
      .default("none")
      .$type<"admin_override" | "models_dev" | "known_embedding" | "none">(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    settledAt: timestamp("settled_at", { withTimezone: true }),
  },
  (table) => [
    uniqueIndex("gateway_budget_reservation_idempotency_uniq").on(
      table.tenantId,
      table.integrationAccessKeyId,
      table.idempotencyKey,
    ),
    index("gateway_budget_reservation_scope_time_idx").on(
      table.tenantId,
      table.integrationAccessKeyId,
      table.createdAt,
    ),
    index("gateway_budget_reservation_tenant_time_idx").on(table.tenantId, table.createdAt),
    uniqueIndex("gateway_budget_reservation_caller_idempotency_uniq")
      .on(table.tenantId, table.userId, table.idempotencyKey)
      .where(sql`${table.integrationAccessKeyId} is null`),
    index("gateway_budget_reservation_user_time_idx").on(table.tenantId, table.userId, table.createdAt),
  ],
)
