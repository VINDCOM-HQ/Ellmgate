import { pgTable, uuid, varchar, text, timestamp, unique } from "drizzle-orm/pg-core"
import { tenantTable } from "./tenant.sql"

export const systemVersionTable = pgTable("system_version", {
  id: uuid("id").defaultRandom().primaryKey(),
  tuiLatestVersion: varchar("tui_latest_version", { length: 32 }),
  tuiReleaseUrl: text("tui_release_url"),
  adminConsoleVersion: varchar("admin_console_version", { length: 32 }).notNull().default("0.1.0"),
  lastCheckedAt: timestamp("last_checked_at", { withTimezone: true }),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
})

export const updateDismissedTable = pgTable("update_dismissed", {
  id: uuid("id").defaultRandom().primaryKey(),
  tenantId: uuid("tenant_id")
    .notNull()
    .references(() => tenantTable.id, { onDelete: "cascade" }),
  component: varchar("component", { length: 32 }).notNull(),
  version: varchar("version", { length: 32 }).notNull(),
  dismissedAt: timestamp("dismissed_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  unique("update_dismissed_tenant_component_version_uniq").on(
    table.tenantId,
    table.component,
    table.version,
  ),
])
