import { pgTable, uuid, varchar, timestamp, text, bigint, date, index, uniqueIndex } from "drizzle-orm/pg-core"
import { tenantTable } from "./tenant.sql"
import { integrationAccessKeyTable } from "./integration-access-key.sql"

export const GATEWAY_USAGE_ROLLUP_VERSION = "usage-rollup-v1" as const

export const gatewayUsageRollupPeriodTypes = ["daily", "monthly"] as const
export type GatewayUsageRollupPeriodType = (typeof gatewayUsageRollupPeriodTypes)[number]

export const gatewayUsageRollupCompletenessStatuses = [
  "complete",
  "cost_omitted",
  "tokens_omitted",
  "tokens_and_cost_omitted",
] as const
export type GatewayUsageRollupCompletenessStatus = (typeof gatewayUsageRollupCompletenessStatuses)[number]

export const gatewayUsageRollupTable = pgTable(
  "gateway_usage_rollup",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenantTable.id, { onDelete: "cascade" }),
    integrationAccessKeyId: uuid("integration_access_key_id")
      .notNull()
      .references(() => integrationAccessKeyTable.id, { onDelete: "cascade" }),
    periodType: text("period_type").notNull().$type<GatewayUsageRollupPeriodType>(),
    periodStart: date("period_start").notNull(),
    sourceSurface: text("source_surface").notNull().default(""),
    provider: varchar("provider", { length: 128 }).notNull().default(""),
    model: varchar("model", { length: 256 }).notNull().default(""),
    requestCount: bigint("request_count", { mode: "number" }).notNull().default(0),
    tokenCount: bigint("token_count", { mode: "number" }).notNull().default(0),
    estimatedCostMicroCents: bigint("estimated_cost_micro_cents", { mode: "number" }),
    omittedTokenCount: bigint("omitted_token_count", { mode: "number" }).notNull().default(0),
    omittedCostCount: bigint("omitted_cost_count", { mode: "number" }).notNull().default(0),
    completenessStatus: text("completeness_status").notNull().$type<GatewayUsageRollupCompletenessStatus>(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    uniqueIndex("gateway_usage_rollup_grain_uniq").on(
      table.tenantId,
      table.integrationAccessKeyId,
      table.periodType,
      table.periodStart,
      table.sourceSurface,
      table.provider,
      table.model,
    ),
    index("gateway_usage_rollup_tenant_period_idx").on(table.tenantId, table.periodType, table.periodStart),
    index("gateway_usage_rollup_tenant_key_period_idx").on(
      table.tenantId,
      table.integrationAccessKeyId,
      table.periodType,
      table.periodStart,
    ),
  ],
)
