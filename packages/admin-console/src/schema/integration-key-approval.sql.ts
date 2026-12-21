import { sql } from "drizzle-orm"
import { boolean, foreignKey, index, pgTable, timestamp, unique, uniqueIndex, uuid } from "drizzle-orm/pg-core"
import { integrationKeyPolicyTable } from "./integration-key-policy.sql"
import { tenantTable } from "./tenant.sql"
import { userTable } from "./user.sql"

export const integrationKeyApprovalTable = pgTable(
  "integration_key_approval",
  {
    id: uuid("id").primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenantTable.id, { onDelete: "cascade" }),
    policyId: uuid("policy_id").notNull(),
    userId: uuid("user_id").notNull(),
    enabled: boolean("enabled").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    unique("integration_key_approval_binding_uniq").on(table.tenantId, table.id, table.userId),
    uniqueIndex("integration_key_approval_active_idx")
      .on(table.tenantId, table.policyId, table.userId)
      .where(sql`${table.enabled} = true`),
    index("integration_key_approval_policy_idx").on(table.tenantId, table.policyId),
    index("integration_key_approval_user_idx").on(table.userId, table.tenantId),
    foreignKey({
      name: "integration_key_approval_policy_fk",
      columns: [table.tenantId, table.policyId],
      foreignColumns: [integrationKeyPolicyTable.tenantId, integrationKeyPolicyTable.id],
    }),
    foreignKey({
      name: "integration_key_approval_user_fk",
      columns: [table.userId, table.tenantId],
      foreignColumns: [userTable.id, userTable.tenantId],
    }).onDelete("cascade"),
  ],
)
