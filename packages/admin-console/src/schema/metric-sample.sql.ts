import { pgTable, uuid, varchar, timestamp, jsonb, doublePrecision, date, index, unique } from "drizzle-orm/pg-core"
import { tenantTable } from "./tenant.sql"

export const metricSampleTable = pgTable(
  "metric_sample",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id").references(() => tenantTable.id, { onDelete: "cascade" }),
    serviceName: varchar("service_name", { length: 128 }).notNull(),
    metricName: varchar("metric_name", { length: 128 }).notNull(),
    eventKey: varchar("event_key", { length: 128 }),
    rolledUpAt: timestamp("rolled_up_at", { withTimezone: true }),
    labels: jsonb("labels").$type<Record<string, string>>().notNull().default({}),
    value: doublePrecision("value").notNull(),
    timestamp: timestamp("timestamp", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique("metric_sample_event_identity_idx").on(table.tenantId, table.metricName, table.eventKey),
    index("metric_sample_tenant_metric_ts_idx").on(table.tenantId, table.metricName, table.timestamp),
    index("metric_sample_service_metric_ts_idx").on(table.serviceName, table.metricName, table.timestamp),
  ],
)

export const metricDailyTable = pgTable(
  "metric_daily",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id").references(() => tenantTable.id, { onDelete: "cascade" }),
    serviceName: varchar("service_name", { length: 128 }).notNull(),
    metricName: varchar("metric_name", { length: 128 }).notNull(),
    labels: jsonb("labels").$type<Record<string, string>>().notNull().default({}),
    value: doublePrecision("value").notNull(),
    date: date("date").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique("metric_daily_identity_idx")
      .on(table.tenantId, table.serviceName, table.metricName, table.labels, table.date)
      .nullsNotDistinct(),
    index("metric_daily_tenant_metric_date_idx").on(table.tenantId, table.metricName, table.date),
  ],
)
