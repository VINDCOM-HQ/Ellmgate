import { pgTable, uuid, varchar, bigint, boolean, timestamp, uniqueIndex, index } from "drizzle-orm/pg-core"
import { tenantTable } from "./tenant.sql"
import { roleTable } from "./role.sql"
import { departmentTable } from "./department.sql"

export const tokenLimitTable = pgTable(
  "token_limit",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenantTable.id, { onDelete: "cascade" }),
    name: varchar("name", { length: 255 }).notNull(),
    target: varchar("target", { length: 16 }).notNull(),
    roleId: uuid("role_id").references(() => roleTable.id, { onDelete: "cascade" }),
    departmentId: uuid("department_id").references(() => departmentTable.id, { onDelete: "cascade" }),
    period: varchar("period", { length: 16 }).notNull(),
    limitType: varchar("limit_type", { length: 16 }).notNull(),
    maxTokens: bigint("max_tokens", { mode: "number" }),
    maxCostMicroCents: bigint("max_cost_micro_cents", { mode: "number" }),
    startsAt: timestamp("starts_at", { withTimezone: true }).notNull(),
    endsAt: timestamp("ends_at", { withTimezone: true }),
    enabled: boolean("enabled").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    uniqueIndex("token_limit_tenant_name_idx").on(table.tenantId, table.name),
    index("token_limit_tenant_idx").on(table.tenantId),
    index("token_limit_department_idx").on(table.tenantId, table.departmentId),
  ],
)
