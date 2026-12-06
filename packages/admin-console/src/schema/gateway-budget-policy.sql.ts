import { pgTable, uuid, varchar, boolean, timestamp, text, bigint, index } from "drizzle-orm/pg-core"
import { sql } from "drizzle-orm"
import { tenantTable } from "./tenant.sql"
import { integrationAccessKeyTable } from "./integration-access-key.sql"
import { userTable } from "./user.sql"
import { roleTable } from "./role.sql"
import { departmentTable } from "./department.sql"

export const GATEWAY_BUDGET_POLICY_VERSION = "budget-hierarchy-v1" as const

export const gatewayBudgetPolicyScopeTypes = ["tenant", "integration_key", "user", "role", "department"] as const
export type GatewayBudgetPolicyScopeType = (typeof gatewayBudgetPolicyScopeTypes)[number]

export const gatewayBudgetPolicyPeriodTypes = ["daily", "monthly"] as const
export type GatewayBudgetPolicyPeriodType = (typeof gatewayBudgetPolicyPeriodTypes)[number]

export const gatewayBudgetPolicyTable = pgTable(
  "gateway_budget_policy",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenantTable.id, { onDelete: "cascade" }),
    integrationAccessKeyId: uuid("integration_access_key_id").references(() => integrationAccessKeyTable.id, {
      onDelete: "cascade",
    }),
    userId: uuid("user_id").references(() => userTable.id, { onDelete: "cascade" }),
    roleId: uuid("role_id").references(() => roleTable.id, { onDelete: "cascade" }),
    departmentId: uuid("department_id").references(() => departmentTable.id, { onDelete: "cascade" }),
    scopeType: text("scope_type").notNull().$type<GatewayBudgetPolicyScopeType>(),
    provider: varchar("provider", { length: 128 }),
    model: varchar("model", { length: 256 }),
    periodType: text("period_type").notNull().$type<GatewayBudgetPolicyPeriodType>(),
    requestLimit: bigint("request_limit", { mode: "number" }),
    tokenLimit: bigint("token_limit", { mode: "number" }),
    estimatedCostLimitMicroCents: bigint("estimated_cost_limit_micro_cents", { mode: "number" }),
    hardLimitEnabled: boolean("hard_limit_enabled").notNull().default(true),
    enabled: boolean("enabled").notNull().default(true),
    policyVersion: text("policy_version").notNull().default(GATEWAY_BUDGET_POLICY_VERSION),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    index("gateway_budget_policy_tenant_enabled_idx").on(table.tenantId, table.enabled, table.scopeType),
    index("gateway_budget_policy_tenant_key_enabled_idx")
      .on(table.tenantId, table.integrationAccessKeyId, table.enabled)
      .where(sql`${table.integrationAccessKeyId} is not null`),
    index("gateway_budget_policy_tenant_subject_idx").on(
      table.tenantId,
      table.scopeType,
      table.userId,
      table.roleId,
      table.departmentId,
    ),
  ],
)
