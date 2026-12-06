import { pgTable, uuid, varchar, integer, timestamp, index } from "drizzle-orm/pg-core"
import { tenantTable } from "./tenant.sql"
import { roleTable } from "./role.sql"

export const toolPermissionTable = pgTable(
  "tool_permission",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenantTable.id, { onDelete: "cascade" }),
    roleId: uuid("role_id")
      .notNull()
      .references(() => roleTable.id, { onDelete: "cascade" }),
    toolId: varchar("tool_id", { length: 255 }).notNull(),
    action: varchar("action", { length: 64 }).notNull(),
    pattern: varchar("pattern", { length: 1024 }),
    priority: integer("priority").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    index("tool_perm_tenant_idx").on(table.tenantId),
    index("tool_perm_role_idx").on(table.roleId),
    index("tool_perm_tool_idx").on(table.tenantId, table.toolId),
  ],
)
