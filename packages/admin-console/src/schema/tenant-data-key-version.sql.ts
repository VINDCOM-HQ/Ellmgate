import { sql } from "drizzle-orm"
import { integer, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid, varchar } from "drizzle-orm/pg-core"
import { tenantTable } from "./tenant.sql"

export const TENANT_DATA_KEY_VERSION_STATES = ["active", "retiring", "retired"] as const
export type TenantDataKeyVersionState = (typeof TENANT_DATA_KEY_VERSION_STATES)[number]

export const tenantDataKeyVersionTable = pgTable(
  "tenant_data_key_version",
  {
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenantTable.id, { onDelete: "cascade" }),
    version: integer("version").notNull(),
    provider: text("provider").notNull(),
    wrappedDek: text("wrapped_dek"),
    state: varchar("state", { length: 16 }).$type<TenantDataKeyVersionState>().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    retiredAt: timestamp("retired_at", { withTimezone: true }),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.version] }),
    uniqueIndex("tenant_data_key_version_active_idx")
      .on(table.tenantId)
      .where(sql`${table.state} = 'active'`),
  ],
)
