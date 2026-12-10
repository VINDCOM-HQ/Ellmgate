import { bigint, check, index, pgTable, primaryKey, timestamp, uuid, varchar } from "drizzle-orm/pg-core"
import { sql } from "drizzle-orm"
import { tenantTable } from "./tenant.sql"

export const DEVICE_AUDIT_DELIVERIES = ["records", "reports"] as const
export type DeviceAuditDelivery = (typeof DEVICE_AUDIT_DELIVERIES)[number]

export const deviceAuditChainTable = pgTable(
  "device_audit_chain",
  {
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenantTable.id, { onDelete: "cascade" }),
    deviceId: varchar("device_id", { length: 128 }).notNull(),
    caller: varchar("caller", { length: 64 }).notNull(),
    enrollment: varchar("enrollment", { length: 96 }).notNull(),
    actorId: uuid("actor_id"),
    agentType: varchar("agent_type", { length: 16 }).notNull(),
    delivery: varchar("delivery", { length: 16 }).$type<DeviceAuditDelivery>().notNull(),
    publicKey: varchar("public_key", { length: 43 }),
    lastSequence: bigint("last_sequence", { mode: "number" }),
    lastHash: varchar("last_hash", { length: 64 }),
    lastRecordAt: timestamp("last_record_at", { withTimezone: true }),
    lastReportAt: timestamp("last_report_at", { withTimezone: true }),
    reportedRecords: bigint("reported_records", { mode: "number" }).notNull().default(0),
    integrityAlerts: bigint("integrity_alerts", { mode: "number" }).notNull().default(0),
    findings: bigint("findings", { mode: "number" }).notNull().default(0),
    lastFinding: varchar("last_finding", { length: 32 }),
    lastFindingAt: timestamp("last_finding_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ name: "device_audit_chain_pkey", columns: [t.tenantId, t.deviceId, t.caller, t.enrollment] }),
    index("device_audit_chain_report_idx").on(t.tenantId, t.lastReportAt),
    check("device_audit_chain_agent_type", sql`${t.agentType} IN ('tui', 'desktop', 'vscode')`),
    check("device_audit_chain_delivery", sql`${t.delivery} IN ('records', 'reports')`),
    check("device_audit_chain_public_key_shape", sql`${t.publicKey} IS NULL OR ${t.publicKey} ~ '^[A-Za-z0-9_-]{43}$'`),
    check("device_audit_chain_last_hash_shape", sql`${t.lastHash} IS NULL OR ${t.lastHash} ~ '^[0-9a-f]{64}$'`),
    check("device_audit_chain_last_sequence_range", sql`${t.lastSequence} IS NULL OR ${t.lastSequence} >= 0`),
    check(
      "device_audit_chain_counters",
      sql`${t.reportedRecords} >= 0 AND ${t.integrityAlerts} >= 0 AND ${t.findings} >= 0`,
    ),
  ],
)
