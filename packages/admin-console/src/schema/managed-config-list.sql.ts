import { pgTable, uuid, varchar, timestamp, jsonb, index, unique } from "drizzle-orm/pg-core"
import { tenantTable } from "./tenant.sql"

export const managedConfigListTable = pgTable(
  "managed_config_list",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenantTable.id, { onDelete: "cascade" }),
    configKey: varchar("config_key", { length: 32 }).notNull(),
    entries: jsonb("entries").notNull().default([]),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    index("managed_config_list_tenant_idx").on(table.tenantId),
    unique("managed_config_list_tenant_key_uniq").on(table.tenantId, table.configKey),
  ],
)
