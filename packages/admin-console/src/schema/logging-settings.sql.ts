import { jsonb, pgTable, timestamp, unique, uuid, varchar } from "drizzle-orm/pg-core"
import type { LoggingSettings } from "@vindcom/platform-core/schemas/logging-settings"
import { tenantTable } from "./tenant.sql"

export const loggingSettingsTable = pgTable(
  "logging_settings",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenantTable.id, { onDelete: "cascade" }),
    level: varchar("level", { length: 8 }).notNull(),
    components: jsonb("components").$type<LoggingSettings.Components>().notNull().default({}),
    debugUntil: timestamp("debug_until", { withTimezone: true }),
    updatedBy: uuid("updated_by"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [unique("logging_settings_tenant_uniq").on(t.tenantId)],
)
