import { sql } from "drizzle-orm"
import {
  pgTable,
  uuid,
  varchar,
  text,
  integer,
  boolean,
  timestamp,
  index,
  uniqueIndex,
  foreignKey,
  check,
  jsonb,
} from "drizzle-orm/pg-core"
import { tenantTable } from "./tenant.sql"
import { userTable } from "./user.sql"
import { enrollmentActivationTable } from "./enrollment-activation.sql"
import { enrollmentUserKeyTable } from "./enrollment-user-key.sql"

export const agentRegistrationTable = pgTable(
  "agent_registration",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenantTable.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => userTable.id, { onDelete: "cascade" }),
    hostname: varchar("hostname", { length: 255 }).notNull(),
    agentVersion: varchar("agent_version", { length: 64 }).notNull(),
    engineVersion: varchar("engine_version", { length: 64 }),
    configStatus: varchar("config_status", { length: 64 }),
    configContract: integer("config_contract"),
    executionElevated: boolean("execution_elevated"),
    executionKinds: jsonb("execution_kinds").$type<string[]>(),
    executionReportedAt: timestamp("execution_reported_at", { withTimezone: true }),
    agentType: varchar("agent_type", { length: 64 }).notNull().default("cli"),
    clientId: varchar("client_id", { length: 255 }),
    sessionCount: integer("session_count").notNull().default(0),
    uptimeSeconds: integer("uptime_seconds").notNull().default(0),
    machineUpn: varchar("machine_upn", { length: 255 }),
    upnMismatch: boolean("upn_mismatch").notNull().default(false),
    deviceId: varchar("device_id", { length: 64 }),
    deviceSecretHash: text("device_secret_hash"),
    lastHeartbeatAt: timestamp("last_heartbeat_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    revokedBy: uuid("revoked_by").references(() => userTable.id, { onDelete: "set null" }),
    enrollmentActivationId: uuid("enrollment_activation_id").references(() => enrollmentActivationTable.id, {
      onDelete: "set null",
    }),
    enrollmentUserKeyId: uuid("enrollment_user_key_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    index("agent_reg_tenant_idx").on(table.tenantId),
    index("agent_reg_user_idx").on(table.userId),
    index("agent_reg_tenant_user_host_idx").on(table.tenantId, table.userId, table.hostname),
    uniqueIndex("agent_reg_device_id_idx")
      .on(table.deviceId)
      .where(sql`${table.deviceId} IS NOT NULL`),
    index("agent_reg_revoked_idx")
      .on(table.tenantId)
      .where(sql`${table.revokedAt} IS NOT NULL`),
    index("agent_reg_enrollment_activation_idx")
      .on(table.enrollmentActivationId)
      .where(sql`${table.enrollmentActivationId} IS NOT NULL`),
    foreignKey({
      name: "agent_registration_enrollment_user_key_id_fk",
      columns: [table.enrollmentUserKeyId, table.tenantId],
      foreignColumns: [enrollmentUserKeyTable.id, enrollmentUserKeyTable.tenantId],
    }).onDelete("set null"),
    index("agent_reg_enrollment_user_key_idx")
      .on(table.enrollmentUserKeyId)
      .where(sql`${table.enrollmentUserKeyId} IS NOT NULL`),
    check(
      "agent_registration_config_status_shape",
      sql`${table.configStatus} IS NULL OR ${table.configStatus} ~ '^[a-z_]{1,64}$'`,
    ),
    check(
      "agent_registration_config_contract_range",
      sql`${table.configContract} IS NULL OR ${table.configContract} BETWEEN 0 AND 10000`,
    ),
    check(
      "agent_registration_execution_kinds_shape",
      sql`${table.executionKinds} IS NULL OR jsonb_typeof(${table.executionKinds}) = 'array'`,
    ),
  ],
)
