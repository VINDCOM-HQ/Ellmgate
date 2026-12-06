import { pgTable, uuid, varchar, timestamp, jsonb, index } from "drizzle-orm/pg-core"
import { tenantTable } from "./tenant.sql"
import { userTable } from "./user.sql"

export const applicationLogTable = pgTable(
  "application_log",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id").references(() => tenantTable.id, { onDelete: "cascade" }),
    serviceName: varchar("service_name", { length: 128 }).notNull(),
    level: varchar("level", { length: 16 }).notNull(),
    message: varchar("message", { length: 8192 }).notNull(),
    requestId: varchar("request_id", { length: 128 }),
    traceId: varchar("trace_id", { length: 64 }),
    sessionId: varchar("session_id", { length: 255 }),
    userId: uuid("user_id").references(() => userTable.id, { onDelete: "set null" }),
    attributes: jsonb("attributes").$type<Record<string, unknown>>().notNull().default({}),
    timestamp: timestamp("timestamp", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("application_log_tenant_timestamp_idx").on(table.tenantId, table.timestamp),
    index("application_log_service_timestamp_idx").on(table.serviceName, table.timestamp),
    index("application_log_trace_idx").on(table.tenantId, table.traceId),
    index("application_log_request_idx").on(table.tenantId, table.requestId),
  ],
)
