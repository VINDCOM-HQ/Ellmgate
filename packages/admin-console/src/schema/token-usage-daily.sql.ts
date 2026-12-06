import { pgTable, uuid, varchar, integer, bigint, timestamp, date, index, unique } from "drizzle-orm/pg-core"
import { tenantTable } from "./tenant.sql"
import { userTable } from "./user.sql"
import { agentRegistrationTable } from "./agent-registration.sql"
import { departmentTable } from "./department.sql"
import { userDepartmentMembershipTable } from "./user-department-membership.sql"

export const tokenUsageDailyTable = pgTable(
  "token_usage_daily",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenantTable.id, { onDelete: "cascade" }),
    userId: uuid("user_id").references(() => userTable.id, { onDelete: "cascade" }),
    agentId: uuid("agent_id").references(() => agentRegistrationTable.id, { onDelete: "set null" }),
    departmentId: uuid("department_id").references(() => departmentTable.id, { onDelete: "set null" }),
    costCentre: varchar("cost_centre", { length: 64 }),
    membershipId: uuid("membership_id").references(() => userDepartmentMembershipTable.id, { onDelete: "set null" }),
    date: date("date").notNull(),
    model: varchar("model", { length: 255 }).notNull(),
    provider: varchar("provider", { length: 128 }).notNull(),
    inputTokens: bigint("input_tokens", { mode: "number" }).notNull().default(0),
    outputTokens: bigint("output_tokens", { mode: "number" }).notNull().default(0),
    reasoningTokens: bigint("reasoning_tokens", { mode: "number" }).notNull().default(0),
    cacheReadTokens: bigint("cache_read_tokens", { mode: "number" }).notNull().default(0),
    cacheWriteTokens: bigint("cache_write_tokens", { mode: "number" }).notNull().default(0),
    costMicroCents: bigint("cost_micro_cents", { mode: "number" }).notNull().default(0),
    requestCount: integer("request_count").notNull().default(0),
    unpricedRequestCount: integer("unpriced_request_count").notNull().default(0),
    estimatedRequestCount: integer("estimated_request_count").notNull().default(0),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    unique("token_usage_daily_unique_idx")
      .on(table.tenantId, table.userId, table.agentId, table.departmentId, table.date, table.model, table.provider)
      .nullsNotDistinct(),
    index("token_usage_daily_tenant_date_idx").on(table.tenantId, table.date),
    index("token_usage_daily_tenant_dept_date_idx").on(table.tenantId, table.departmentId, table.date),
  ],
)
