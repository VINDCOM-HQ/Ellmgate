import { pgTable, uuid, varchar, bigint, date, timestamp, index } from "drizzle-orm/pg-core"
import { tenantTable } from "./tenant.sql"
import { departmentTable } from "./department.sql"
import { userTable } from "./user.sql"

export const usageAdjustmentTable = pgTable(
  "usage_adjustment",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenantTable.id, { onDelete: "cascade" }),
    departmentId: uuid("department_id").references(() => departmentTable.id, { onDelete: "set null" }),
    periodStart: date("period_start").notNull(),
    periodEnd: date("period_end").notNull(),
    costMicroCentsDelta: bigint("cost_micro_cents_delta", { mode: "number" }).notNull().default(0),
    tokenDelta: bigint("token_delta", { mode: "number" }).notNull().default(0),
    reason: varchar("reason", { length: 500 }).notNull(),
    createdByUserId: uuid("created_by_user_id")
      .notNull()
      .references(() => userTable.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("usage_adjustment_tenant_period_idx").on(table.tenantId, table.periodStart, table.periodEnd),
    index("usage_adjustment_tenant_dept_idx").on(table.tenantId, table.departmentId),
  ],
)
