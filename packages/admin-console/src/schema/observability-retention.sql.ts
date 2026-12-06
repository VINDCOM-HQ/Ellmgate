import { pgTable, uuid, integer, timestamp, varchar, primaryKey, index } from "drizzle-orm/pg-core"
import { sql } from "drizzle-orm"
import { tenantTable } from "./tenant.sql"

export const observabilityRetentionTable = pgTable("observability_retention", {
  tenantId: uuid("tenant_id")
    .primaryKey()
    .references(() => tenantTable.id, { onDelete: "cascade" }),
  applicationLogDays: integer("application_log_days").notNull().default(30),
  traceSpanDays: integer("trace_span_days").notNull().default(30),
  auditTrailDays: integer("audit_trail_days").notNull().default(365),
  updatedBy: uuid("updated_by"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
})

export const auditAuthFailureWindowTable = pgTable(
  "audit_auth_failure_window",
  {
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenantTable.id, { onDelete: "cascade" }),
    ipAddress: varchar("ip_address", { length: 45 }).notNull(),
    path: varchar("path", { length: 512 }).notNull(),
    windowStart: timestamp("window_start", { withTimezone: true }).notNull(),
    attempts: integer("attempts").notNull().default(0),
    suppressed: integer("suppressed").notNull().default(0),
    firstSeen: timestamp("first_seen", { withTimezone: true }).notNull().defaultNow(),
    lastSeen: timestamp("last_seen", { withTimezone: true }).notNull().defaultNow(),
    summarisedAt: timestamp("summarised_at", { withTimezone: true }),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.ipAddress, table.path, table.windowStart] }),
    index("audit_auth_failure_window_pending_idx")
      .on(table.windowStart)
      .where(sql`${table.summarisedAt} IS NULL`),
  ],
)
