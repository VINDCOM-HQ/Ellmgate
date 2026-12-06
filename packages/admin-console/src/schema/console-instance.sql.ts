import { index, integer, pgTable, timestamp, varchar } from "drizzle-orm/pg-core"

export const consoleInstanceTable = pgTable(
  "console_instance",
  {
    instanceId: varchar("instance_id", { length: 64 }).primaryKey(),
    schemaVersion: integer("schema_version").notNull(),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("console_instance_last_seen_idx").on(table.lastSeenAt)],
)
