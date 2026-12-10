import { sql } from "drizzle-orm"
import { boolean, check, index, jsonb, pgTable, timestamp, uuid, varchar } from "drizzle-orm/pg-core"
import type { ElevatedExecution } from "@vindcom/platform-core/schemas/elevated-execution"
import { tenantTable } from "./tenant.sql"
import { userTable } from "./user.sql"

export const elevatedExecutionEntryTable = pgTable(
  "elevated_execution_entry",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenantTable.id, { onDelete: "cascade" }),
    mode: varchar("mode", { length: 16, enum: ["refuse", "approve", "allow"] })
      .notNull()
      .default("refuse"),
    people: jsonb("people").$type<ElevatedExecution.People>().notNull(),
    devices: jsonb("devices").$type<ElevatedExecution.Devices>().notNull(),
    requireHardwareKey: boolean("require_hardware_key").notNull().default(false),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    note: varchar("note", { length: 500 }).notNull().default(""),
    enabled: boolean("enabled").notNull().default(true),
    createdBy: uuid("created_by").references(() => userTable.id, { onDelete: "set null" }),
    updatedBy: uuid("updated_by").references(() => userTable.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    index("elevated_execution_entry_tenant_idx").on(table.tenantId),
    check("elevated_execution_entry_mode_check", sql`${table.mode} IN ('refuse', 'approve', 'allow')`),
    check(
      "elevated_execution_entry_people_check",
      sql`jsonb_typeof(${table.people}) = 'object' AND (${table.people} ->> 'kind') IN ('anyone', 'selected')`,
    ),
    check(
      "elevated_execution_entry_devices_check",
      sql`jsonb_typeof(${table.devices}) = 'object' AND (${table.devices} ->> 'kind') IN ('any', 'selected')`,
    ),
  ],
)
