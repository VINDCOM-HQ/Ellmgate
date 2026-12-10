import { check, index, integer, pgTable, primaryKey, timestamp, uuid, varchar } from "drizzle-orm/pg-core"
import { sql } from "drizzle-orm"
import { tenantTable } from "./tenant.sql"
import { userTable } from "./user.sql"

export const CLIENT_COMPATIBILITY_SIGNAL_SOURCES = ["audit_batch", "config_request"] as const
export type ClientCompatibilitySignalSource = (typeof CLIENT_COMPATIBILITY_SIGNAL_SOURCES)[number]

export const clientCompatibilitySignalTable = pgTable(
  "client_compatibility_signal",
  {
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenantTable.id, { onDelete: "cascade" }),
    source: varchar("source", { length: 32 }).$type<ClientCompatibilitySignalSource>().notNull(),
    deviceKey: varchar("device_key", { length: 128 }).notNull(),
    userId: uuid("user_id").references(() => userTable.id, { onDelete: "set null" }),
    agentType: varchar("agent_type", { length: 64 }),
    clientVersion: varchar("client_version", { length: 64 }),
    reason: varchar("reason", { length: 64 }).notNull(),
    seenCount: integer("seen_count").notNull().default(1),
    firstSeenAt: timestamp("first_seen_at", { withTimezone: true }).notNull().defaultNow(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ name: "client_compatibility_signal_pkey", columns: [t.tenantId, t.source, t.deviceKey] }),
    index("client_compatibility_signal_seen_idx").on(t.tenantId, t.lastSeenAt),
    check("client_compatibility_signal_source_known", sql`${t.source} IN ('audit_batch', 'config_request')`),
    check("client_compatibility_signal_device_key_shape", sql`${t.deviceKey} ~ '^[!-~]{1,128}$'`),
    check("client_compatibility_signal_reason_shape", sql`${t.reason} ~ '^[a-z_]{1,64}$'`),
    check(
      "client_compatibility_signal_agent_type_shape",
      sql`${t.agentType} IS NULL OR ${t.agentType} ~ '^[a-z]{1,64}$'`,
    ),
    check(
      "client_compatibility_signal_version_shape",
      sql`${t.clientVersion} IS NULL OR ${t.clientVersion} ~ '^[0-9A-Za-z.+-]{1,64}$'`,
    ),
    check("client_compatibility_signal_seen_count_positive", sql`${t.seenCount} >= 1`),
  ],
)
