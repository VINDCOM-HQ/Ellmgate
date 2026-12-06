import { pgTable, uuid, varchar, integer, jsonb, timestamp, index, uniqueIndex } from "drizzle-orm/pg-core"
import { tenantTable } from "./tenant.sql"
import { userTable } from "./user.sql"

export const traceSpanTable = pgTable(
  "trace_span",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenantTable.id, { onDelete: "cascade" }),
    traceId: varchar("trace_id", { length: 64 }).notNull(),
    spanId: varchar("span_id", { length: 32 }).notNull(),
    parentSpanId: varchar("parent_span_id", { length: 32 }),
    name: varchar("name", { length: 255 }).notNull(),
    kind: varchar("kind", { length: 32 }),
    serviceName: varchar("service_name", { length: 128 }),
    sessionId: varchar("session_id", { length: 255 }),
    userId: uuid("user_id").references(() => userTable.id, { onDelete: "set null" }),
    startTime: timestamp("start_time", { withTimezone: true }).notNull(),
    endTime: timestamp("end_time", { withTimezone: true }),
    durationMs: integer("duration_ms"),
    status: varchar("status", { length: 16 }).notNull().default("unset"),
    attributes: jsonb("attributes").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("trace_span_identity_idx").on(table.tenantId, table.traceId, table.spanId),
    index("trace_span_tenant_trace_idx").on(table.tenantId, table.traceId),
    index("trace_span_tenant_start_idx").on(table.tenantId, table.startTime),
  ],
)
