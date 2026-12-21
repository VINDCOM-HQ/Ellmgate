import { sql } from "drizzle-orm"
import { check, foreignKey, index, pgTable, primaryKey, timestamp, uuid, varchar } from "drizzle-orm/pg-core"
import { integrationAccessKeyTable } from "./integration-access-key.sql"

export const integrationObservedClientToolTable = pgTable(
  "integration_observed_client_tool",
  {
    tenantId: uuid("tenant_id").notNull(),
    integrationAccessKeyId: uuid("integration_access_key_id").notNull(),
    name: varchar("name", { length: 64 }).notNull(),
    firstSeenAt: timestamp("first_seen_at", { withTimezone: true }).notNull().defaultNow(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("integration_observed_client_tool_last_seen_idx").on(table.tenantId, table.lastSeenAt),
    primaryKey({
      name: "integration_observed_client_tool_pk",
      columns: [table.tenantId, table.integrationAccessKeyId, table.name],
    }),
    foreignKey({
      name: "integration_observed_client_tool_key_fk",
      columns: [table.tenantId, table.integrationAccessKeyId],
      foreignColumns: [integrationAccessKeyTable.tenantId, integrationAccessKeyTable.id],
    }).onDelete("cascade"),
    check(
      "integration_observed_client_tool_name_check",
      sql`${table.name} <> '' AND ${table.name} COLLATE "C" !~ '[^A-Za-z0-9_-]'`,
    ),
    check("integration_observed_client_tool_time_check", sql`${table.lastSeenAt} >= ${table.firstSeenAt}`),
  ],
)
