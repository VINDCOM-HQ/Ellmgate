import { pgTable, uuid, varchar, boolean, timestamp, text, index, unique } from "drizzle-orm/pg-core"
import { tenantTable } from "./tenant.sql"

export const managedCommandTable = pgTable(
  "managed_command",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenantTable.id, { onDelete: "cascade" }),
    name: varchar("name", { length: 128 }).notNull(),
    template: text("template").notNull(),
    description: varchar("description", { length: 512 }),
    agent: varchar("agent", { length: 128 }),
    model: varchar("model", { length: 255 }),
    subtask: boolean("subtask"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    index("managed_command_tenant_idx").on(table.tenantId),
    unique("managed_command_tenant_name_uniq").on(table.tenantId, table.name),
  ],
)
