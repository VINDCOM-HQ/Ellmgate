import { pgTable, uuid, boolean, integer, text, timestamp, jsonb } from "drizzle-orm/pg-core"
import { tenantTable } from "./tenant.sql"

export const advisorConfigTable = pgTable("advisor_config", {
  id: uuid("id").defaultRandom().primaryKey(),
  tenantId: uuid("tenant_id")
    .notNull()
    .references(() => tenantTable.id, { onDelete: "cascade" })
    .unique(),
  enabled: boolean("enabled").notNull().default(true),
  sensitivity: text("sensitivity").notNull().default("balanced"),
  checkCategories: jsonb("check_categories")
    .$type<string[]>()
    .notNull()
    .default(["hallucinations", "logic_errors", "security_risks", "destructive_ops"]),
  safeCommandCategories: jsonb("safe_command_categories")
    .$type<string[]>()
    .notNull()
    .default(["network_diagnostics", "system_info", "dev_tools", "file_inspection", "package_managers"]),
  model: text("model"),
  maxTokens: integer("max_tokens").notNull().default(200),
  highRiskTools: jsonb("high_risk_tools").$type<string[]>().notNull().default([]),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
})
