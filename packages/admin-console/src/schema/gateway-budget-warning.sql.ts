import { index, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core"
import { tenantTable } from "./tenant.sql"
import { gatewayBudgetPolicyTable } from "./gateway-budget-policy.sql"

export const gatewayBudgetWarningTable = pgTable(
  "gateway_budget_warning",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenantTable.id, { onDelete: "cascade" }),
    policyId: uuid("policy_id")
      .notNull()
      .references(() => gatewayBudgetPolicyTable.id, { onDelete: "cascade" }),
    periodStart: timestamp("period_start", { withTimezone: true }).notNull(),
    limitKind: text("limit_kind").notNull().$type<"requests" | "tokens" | "cost">(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("gateway_budget_warning_policy_period_uniq").on(table.policyId, table.periodStart),
    index("gateway_budget_warning_tenant_time_idx").on(table.tenantId, table.createdAt),
  ],
)
