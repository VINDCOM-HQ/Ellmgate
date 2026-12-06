import { bigint, index, jsonb, pgTable, timestamp, uniqueIndex, uuid, varchar } from "drizzle-orm/pg-core"
import { tenantTable } from "./tenant.sql"
import { userTable } from "./user.sql"
import { departmentTable } from "./department.sql"

export const tokenLimitReservationTable = pgTable(
  "token_limit_reservation",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenantTable.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => userTable.id, { onDelete: "cascade" }),
    departmentId: uuid("department_id").references(() => departmentTable.id, { onDelete: "set null" }),
    idempotencyKey: varchar("idempotency_key", { length: 128 }).notNull(),
    provider: varchar("provider", { length: 128 }).notNull(),
    model: varchar("model", { length: 256 }).notNull(),
    status: varchar("status", { length: 16 }).notNull().default("reserved").$type<"reserved" | "settled">(),
    reservedInputTokens: bigint("reserved_input_tokens", { mode: "number" }).notNull(),
    reservedOutputTokens: bigint("reserved_output_tokens", { mode: "number" }).notNull(),
    reservedCostMicroCents: bigint("reserved_cost_micro_cents", { mode: "number" }),
    actualInputTokens: bigint("actual_input_tokens", { mode: "number" }),
    actualOutputTokens: bigint("actual_output_tokens", { mode: "number" }),
    actualCostMicroCents: bigint("actual_cost_micro_cents", { mode: "number" }),
    pricingRates: jsonb("pricing_rates").$type<Record<string, number> | null>(),
    pricingSource: varchar("pricing_source", { length: 32 })
      .notNull()
      .default("none")
      .$type<"admin_override" | "models_dev" | "known_embedding" | "none">(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    settledAt: timestamp("settled_at", { withTimezone: true }),
  },
  (table) => [
    uniqueIndex("token_limit_reservation_idempotency_uniq").on(table.tenantId, table.userId, table.idempotencyKey),
    index("token_limit_reservation_user_time_idx").on(table.tenantId, table.userId, table.createdAt),
    index("token_limit_reservation_department_time_idx").on(table.tenantId, table.departmentId, table.createdAt),
  ],
)
