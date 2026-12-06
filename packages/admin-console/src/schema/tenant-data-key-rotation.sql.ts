import { sql } from "drizzle-orm"
import { index, integer, jsonb, pgTable, timestamp, uniqueIndex, uuid, varchar } from "drizzle-orm/pg-core"
import { tenantTable } from "./tenant.sql"

export const TENANT_DATA_KEY_ROTATION_STATUSES = ["running", "completed", "cancelled"] as const
export type TenantDataKeyRotationStatus = (typeof TENANT_DATA_KEY_ROTATION_STATUSES)[number]

export const tenantDataKeyRotationTable = pgTable(
  "tenant_data_key_rotation",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenantTable.id, { onDelete: "cascade" }),
    fromVersion: integer("from_version").notNull(),
    toVersion: integer("to_version").notNull(),
    status: varchar("status", { length: 16 }).$type<TenantDataKeyRotationStatus>().notNull().default("running"),
    resealedCount: integer("resealed_count").notNull().default(0),
    remainingCount: integer("remaining_count").notNull().default(0),
    unreadableCount: integer("unreadable_count").notNull().default(0),
    blockedReason: varchar("blocked_reason", { length: 64 }),
    progress: jsonb("progress").notNull().default({}),
    startedBy: uuid("started_by"),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    resealedAt: timestamp("resealed_at", { withTimezone: true }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
    cancelledBy: uuid("cancelled_by"),
    nextRunAt: timestamp("next_run_at", { withTimezone: true }).notNull().defaultNow(),
    leaseOwner: varchar("lease_owner", { length: 64 }),
    leaseExpiresAt: timestamp("lease_expires_at", { withTimezone: true }),
  },
  (table) => [
    uniqueIndex("tenant_data_key_rotation_running_idx")
      .on(table.tenantId)
      .where(sql`${table.status} = 'running'`),
    index("tenant_data_key_rotation_tenant_started_idx").on(table.tenantId, table.startedAt),
  ],
)
