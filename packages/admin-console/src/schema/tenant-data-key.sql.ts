import { pgTable, uuid, text, timestamp, integer } from "drizzle-orm/pg-core"
import { tenantTable } from "./tenant.sql"

export const tenantDataKeyTable = pgTable("tenant_data_key", {
  tenantId: uuid("tenant_id")
    .primaryKey()
    .references(() => tenantTable.id, { onDelete: "cascade" }),
  provider: text("provider").notNull(),
  wrappedDek: text("wrapped_dek").notNull(),
  activeVersion: integer("active_version").notNull().default(1),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  rotatedAt: timestamp("rotated_at", { withTimezone: true }),
})
