import { sql } from "drizzle-orm"
import {
  foreignKey,
  index,
  pgTable,
  primaryKey,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
  type AnyPgColumn,
} from "drizzle-orm/pg-core"
import { EnrollmentUserKeyAdmin } from "@vindcom/platform-core/schemas/enrollment-user-key-admin"
import { tenantTable } from "./tenant.sql"
import { userTable } from "./user.sql"
import { enrollmentActivationTable } from "./enrollment-activation.sql"

export const USER_KEY_STATUSES = EnrollmentUserKeyAdmin.STATUSES
export const USER_KEY_BINDINGS = EnrollmentUserKeyAdmin.BINDINGS
export const USER_KEY_STATUS_REASONS = EnrollmentUserKeyAdmin.STATUS_REASONS

export const enrollmentUserKeyTable = pgTable(
  "enrollment_user_key",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenantTable.id, { onDelete: "cascade" }),
    activationId: uuid("activation_id").notNull(),
    userId: uuid("user_id").references(() => userTable.id, { onDelete: "set null" }),
    osAccount: varchar("os_account", { length: 43 }).notNull(),
    keyPub: varchar("key_pub", { length: 43 }).notNull(),
    keyThumbprint: varchar("key_thumbprint", { length: 43 }).notNull(),
    binding: varchar("binding", { length: 16, enum: USER_KEY_BINDINGS }).notNull(),
    status: varchar("status", { length: 16, enum: USER_KEY_STATUSES }).notNull().default("active"),
    statusReason: varchar("status_reason", { length: 32, enum: USER_KEY_STATUS_REASONS }),
    attestedAt: timestamp("attested_at", { withTimezone: true }),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }),
    supersededBy: uuid("superseded_by").references((): AnyPgColumn => enrollmentUserKeyTable.id, {
      onDelete: "set null",
    }),
    closedAt: timestamp("closed_at", { withTimezone: true }),
    closedBy: uuid("closed_by").references(() => userTable.id, { onDelete: "set null" }),
    platform: varchar("platform", { length: 16 }),
    agentVersion: varchar("agent_version", { length: 64 }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    foreignKey({
      name: "enrollment_user_key_activation_fk",
      columns: [table.activationId, table.tenantId],
      foreignColumns: [enrollmentActivationTable.id, enrollmentActivationTable.tenantId],
    }).onDelete("cascade"),
    uniqueIndex("enrollment_user_key_thumbprint_idx").on(table.keyThumbprint),
    uniqueIndex("enrollment_user_key_id_tenant_idx").on(table.id, table.tenantId),
    uniqueIndex("enrollment_user_key_active_tuple_idx")
      .on(table.activationId, table.userId, table.osAccount)
      .where(sql`${table.status} = 'active'`),
    index("enrollment_user_key_active_activation_idx")
      .on(table.activationId)
      .where(sql`${table.status} = 'active'`),
    index("enrollment_user_key_active_user_idx")
      .on(table.tenantId, table.userId)
      .where(sql`${table.status} = 'active'`),
    index("enrollment_user_key_feed_idx")
      .on(table.tenantId, table.closedAt, table.id)
      .where(sql`${table.status} <> 'active'`),
    index("enrollment_user_key_dormancy_idx")
      .on(table.tenantId, table.lastSeenAt)
      .where(sql`${table.status} = 'active'`),
  ],
)

export const enrollmentUserKeyBlockTable = pgTable(
  "enrollment_user_key_block",
  {
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenantTable.id, { onDelete: "cascade" }),
    activationId: uuid("activation_id").notNull(),
    userId: uuid("user_id")
      .notNull()
      .references(() => userTable.id, { onDelete: "cascade" }),
    blockedAt: timestamp("blocked_at", { withTimezone: true }).notNull().defaultNow(),
    blockedBy: uuid("blocked_by").references(() => userTable.id, { onDelete: "set null" }),
    sourceUserKeyId: uuid("source_user_key_id").references(() => enrollmentUserKeyTable.id, { onDelete: "set null" }),
  },
  (table) => [
    primaryKey({ columns: [table.activationId, table.userId] }),
    foreignKey({
      name: "enrollment_user_key_block_activation_fk",
      columns: [table.activationId, table.tenantId],
      foreignColumns: [enrollmentActivationTable.id, enrollmentActivationTable.tenantId],
    }).onDelete("cascade"),
    index("enrollment_user_key_block_tenant_idx").on(table.tenantId, table.activationId),
  ],
)
