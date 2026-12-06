import { pgTable, uuid, varchar, boolean, timestamp, jsonb, integer, index } from "drizzle-orm/pg-core"
import { tenantTable } from "./tenant.sql"

export const policyTable = pgTable(
  "policy",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenantTable.id, { onDelete: "cascade" }),
    name: varchar("name", { length: 255 }).notNull(),
    type: varchar("type", { length: 64 }).notNull(),
    rules: jsonb("rules").$type<Record<string, unknown>[]>().notNull().default([]),
    roleIds: jsonb("role_ids").$type<string[]>().notNull().default([]),
    userIds: jsonb("user_ids").$type<string[]>().notNull().default([]),
    priority: integer("priority").notNull().default(0),
    enabled: boolean("enabled").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [index("policy_tenant_idx").on(table.tenantId), index("policy_type_idx").on(table.tenantId, table.type)],
)
