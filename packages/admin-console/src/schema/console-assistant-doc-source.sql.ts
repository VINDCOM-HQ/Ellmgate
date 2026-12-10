import { pgTable, timestamp, unique, uuid, varchar } from "drizzle-orm/pg-core"
import { tenantTable } from "./tenant.sql"

export const consoleAssistantDocSourceTable = pgTable(
  "console_assistant_doc_source",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenantTable.id, { onDelete: "cascade" }),
    name: varchar("name", { length: 80 }).notNull(),
    url: varchar("url", { length: 2048 }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [unique("console_assistant_doc_source_tenant_url_uniq").on(table.tenantId, table.url)],
)
