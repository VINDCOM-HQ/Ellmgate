import { pgTable, uuid, varchar, text, timestamp, index, uniqueIndex, foreignKey } from "drizzle-orm/pg-core"
import { tenantTable } from "./tenant.sql"
import { userTable } from "./user.sql"

export const departmentTable = pgTable(
  "department",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenantTable.id, { onDelete: "cascade" }),
    name: varchar("name", { length: 255 }).notNull(),
    code: varchar("code", { length: 64 }).notNull(),
    costCentre: varchar("cost_centre", { length: 64 }).notNull(),
    glAccount: varchar("gl_account", { length: 64 }),
    parentDepartmentId: uuid("parent_department_id"),
    path: text("path").notNull(),
    budgetOwnerUserId: uuid("budget_owner_user_id").references(() => userTable.id, { onDelete: "set null" }),
    externalSource: varchar("external_source", { length: 64 }),
    externalId: varchar("external_id", { length: 255 }),
    status: varchar("status", { length: 16 }).notNull().default("active"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    foreignKey({
      name: "department_parent_department_id_fkey",
      columns: [table.parentDepartmentId],
      foreignColumns: [table.id],
    }).onDelete("set null"),
    uniqueIndex("department_tenant_code_idx").on(table.tenantId, table.code),
    index("department_tenant_parent_idx").on(table.tenantId, table.parentDepartmentId),
    index("department_tenant_path_idx").on(table.tenantId, table.path),
  ],
)
