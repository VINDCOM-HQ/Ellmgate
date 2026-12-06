import {
  pgEnum,
  pgTable,
  uuid,
  varchar,
  boolean,
  timestamp,
  jsonb,
  text,
  index,
  uniqueIndex,
} from "drizzle-orm/pg-core"
import { tenantTable } from "./tenant.sql"
import { userTable } from "./user.sql"

export const sandboxScopeEnum = pgEnum("sandbox_scope", ["hostname", "group", "user"])

export const sandboxModeEnum = pgEnum("sandbox_mode", ["off", "workspace", "strict"])

export const sandboxPolicyTable = pgTable(
  "sandbox_policy",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenantTable.id, { onDelete: "cascade" }),
    scope: sandboxScopeEnum("scope").notNull(),
    scopeId: varchar("scope_id", { length: 255 }).notNull(),
    mode: sandboxModeEnum("mode").notNull().default("off"),
    allowNetwork: boolean("allow_network").notNull().default(false),
    allowHosts: jsonb("allow_hosts").$type<string[]>().notNull().default([]),
    allowPaths: jsonb("allow_paths").$type<string[]>().notNull().default([]),
    reason: text("reason"),
    createdBy: uuid("created_by").references(() => userTable.id, { onDelete: "set null" }),
    createdByEmail: varchar("created_by_email", { length: 320 }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    index("sandbox_policy_tenant_idx").on(table.tenantId),
    uniqueIndex("sandbox_policy_tenant_scope_scope_id_idx").on(table.tenantId, table.scope, table.scopeId),
  ],
)
