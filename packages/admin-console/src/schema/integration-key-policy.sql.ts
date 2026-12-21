import { sql } from "drizzle-orm"
import { boolean, check, integer, jsonb, pgTable, timestamp, unique, uuid, varchar } from "drizzle-orm/pg-core"
import { tenantTable } from "./tenant.sql"

export const integrationKeyPolicyTable = pgTable(
  "integration_key_policy",
  {
    id: uuid("id").primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenantTable.id, { onDelete: "cascade" }),
    label: varchar("label", { length: 255 }).notNull(),
    roleIds: jsonb("role_ids").$type<string[]>().notNull(),
    allowedModelIds: jsonb("allowed_model_ids").$type<string[]>().notNull().default([]),
    mcpServerNames: jsonb("mcp_server_names").$type<string[]>().notNull().default([]),
    rateLimitRpm: integer("rate_limit_rpm"),
    expiresInHours: integer("expires_in_hours").notNull(),
    enabled: boolean("enabled").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    unique("integration_key_policy_binding_uniq").on(table.tenantId, table.id),
    check(
      "integration_key_policy_role_ids_check",
      sql`jsonb_typeof(${table.roleIds}) = 'array' AND jsonb_array_length(${table.roleIds}) > 0`,
    ),
    check("integration_key_policy_models_check", sql`jsonb_typeof(${table.allowedModelIds}) = 'array'`),
    check("integration_key_policy_mcp_servers_check", sql`jsonb_typeof(${table.mcpServerNames}) = 'array'`),
    check("integration_key_policy_rate_limit_check", sql`${table.rateLimitRpm} BETWEEN 1 AND 10000`),
    check("integration_key_policy_expiry_check", sql`${table.expiresInHours} > 0`),
  ],
)
