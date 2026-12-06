import { pgTable, uuid, varchar, boolean, timestamp, jsonb, index, uniqueIndex } from "drizzle-orm/pg-core"
import type { EffortPolicy } from "@vindcom/platform-core/schemas/effort-policy"
import type { AdvisorConfig } from "@vindcom/platform-core/schemas/advisor-config"
import { tenantTable } from "./tenant.sql"

export type RolePermissions = Record<string, boolean | string | EffortPolicy.Managed | AdvisorConfig.RoleOverride>

export const roleTable = pgTable(
  "role",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenantTable.id, { onDelete: "cascade" }),
    name: varchar("name", { length: 255 }).notNull(),
    entraGroupIds: jsonb("entra_group_ids").$type<string[]>().notNull().default([]),
    idpGroupIds: jsonb("idp_group_ids").$type<string[]>().notNull().default([]),
    permissions: jsonb("permissions").$type<RolePermissions>().notNull().default({}),
    applicability: varchar("applicability", { length: 32 })
      .$type<"explicit_groups" | "explicit_subjects" | "tenant_default">()
      .notNull()
      .default("explicit_groups"),
    isSystem: boolean("is_system").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    index("role_tenant_idx").on(table.tenantId),
    uniqueIndex("role_tenant_name_idx").on(table.tenantId, table.name),
  ],
)
