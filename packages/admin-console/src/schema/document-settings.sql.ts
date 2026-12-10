import { boolean, pgTable, timestamp, unique, uuid } from "drizzle-orm/pg-core"
import { tenantTable } from "./tenant.sql"

export const documentSettingsTable = pgTable(
  "document_settings",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenantTable.id, { onDelete: "cascade" }),
    pagePreviewsToModel: boolean("page_previews_to_model").notNull().default(true),
    updatedBy: uuid("updated_by"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [unique("document_settings_tenant_uniq").on(t.tenantId)],
)
