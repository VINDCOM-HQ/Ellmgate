import { index, integer, pgTable, timestamp, uuid } from "drizzle-orm/pg-core"
import { sql } from "drizzle-orm"
import { tenantTable } from "./tenant.sql"

export const policyPriorityRenumberingTable = pgTable(
  "policy_priority_renumbering",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenantTable.id, { onDelete: "cascade" }),
    policyId: uuid("policy_id").notNull(),
    fromPriority: integer("from_priority").notNull(),
    toPriority: integer("to_priority").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    auditedAt: timestamp("audited_at", { withTimezone: true }),
  },
  (t) => [index("policy_priority_renumbering_unaudited_idx").on(t.tenantId).where(sql`${t.auditedAt} IS NULL`)],
)
