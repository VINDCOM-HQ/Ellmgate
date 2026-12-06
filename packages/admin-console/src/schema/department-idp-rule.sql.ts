import { pgTable, uuid, varchar, integer, boolean, timestamp, index, uniqueIndex } from "drizzle-orm/pg-core"
import { tenantTable } from "./tenant.sql"
import { departmentTable } from "./department.sql"

export const departmentIdpRuleTable = pgTable(
  "department_idp_rule",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenantTable.id, { onDelete: "cascade" }),
    departmentId: uuid("department_id")
      .notNull()
      .references(() => departmentTable.id, { onDelete: "cascade" }),
    idpGroupId: varchar("idp_group_id", { length: 255 }).notNull(),
    priority: integer("priority").notNull().default(0),
    enabled: boolean("enabled").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    uniqueIndex("department_idp_rule_tenant_group_idx").on(table.tenantId, table.idpGroupId),
    index("department_idp_rule_tenant_dept_idx").on(table.tenantId, table.departmentId),
  ],
)
