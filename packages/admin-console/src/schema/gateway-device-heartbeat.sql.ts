import { bigint, index, integer, pgTable, primaryKey, timestamp, uuid, varchar } from "drizzle-orm/pg-core"
import { tenantTable } from "./tenant.sql"

export const gatewayDeviceHeartbeatTable = pgTable(
  "gateway_device_heartbeat",
  {
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenantTable.id, { onDelete: "cascade" }),
    instanceId: varchar("instance_id", { length: 128 }).notNull(),
    windowStart: timestamp("window_start", { withTimezone: true }).notNull(),
    windowEnd: timestamp("window_end", { withTimezone: true }).notNull().defaultNow(),
    gatewayVersion: varchar("gateway_version", { length: 64 }).notNull(),
    minReportingVersion: integer("min_reporting_version").notNull(),
    heartbeats: integer("heartbeats").notNull().default(0),
    evaluatedEnforce: bigint("evaluated_enforce", { mode: "number" }).notNull().default(0),
    evaluatedReport: bigint("evaluated_report", { mode: "number" }).notNull().default(0),
    refused: bigint("refused", { mode: "number" }).notNull().default(0),
    wouldRefuse: bigint("would_refuse", { mode: "number" }).notNull().default(0),
    droppedQueueFull: bigint("dropped_queue_full", { mode: "number" }).notNull().default(0),
    droppedWindowCap: bigint("dropped_window_cap", { mode: "number" }).notNull().default(0),
    droppedDeliveryFailed: bigint("dropped_delivery_failed", { mode: "number" }).notNull().default(0),
    droppedRequests: bigint("dropped_requests", { mode: "number" }).notNull().default(0),
    firstSeenAt: timestamp("first_seen_at", { withTimezone: true }).notNull().defaultNow(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.instanceId, table.windowStart] }),
    index("gateway_device_heartbeat_seen_idx").on(table.tenantId, table.lastSeenAt),
    index("gateway_device_heartbeat_last_seen_idx").on(table.lastSeenAt),
  ],
)
