import { pgTable, uuid, varchar, boolean, timestamp, index } from "drizzle-orm/pg-core"
import { tenantTable } from "./tenant.sql"
import { userTable } from "./user.sql"
import { departmentTable } from "./department.sql"

export const userDepartmentMembershipTable = pgTable(
  "user_department_membership",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenantTable.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => userTable.id, { onDelete: "cascade" }),
    departmentId: uuid("department_id")
      .notNull()
      .references(() => departmentTable.id, { onDelete: "cascade" }),
    isPrimary: boolean("is_primary").notNull().default(true),
    effectiveFrom: timestamp("effective_from", { withTimezone: true }).notNull(),
    effectiveTo: timestamp("effective_to", { withTimezone: true }),
    source: varchar("source", { length: 32 }).notNull().default("manual"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    index("user_dept_membership_tenant_user_idx").on(table.tenantId, table.userId, table.effectiveFrom),
    index("user_dept_membership_tenant_dept_idx").on(table.tenantId, table.departmentId),
    index("user_dept_membership_primary_idx").on(table.tenantId, table.userId, table.isPrimary),
  ],
)
