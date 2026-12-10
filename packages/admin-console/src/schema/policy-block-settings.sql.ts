import { boolean, integer, pgTable, timestamp, unique, uuid, varchar } from "drizzle-orm/pg-core"
import type { PolicyBlock } from "@vindcom/platform-core/schemas/policy-block"
import { tenantTable } from "./tenant.sql"

export const policyBlockSettingsTable = pgTable(
  "policy_block_settings",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenantTable.id, { onDelete: "cascade" }),
    defaultMode: varchar("default_mode", { length: 16 }).$type<PolicyBlock.Mode>().notNull().default("end_turn"),
    allowPolicyOverride: boolean("allow_policy_override").notNull().default(false),
    perTurnLimit: integer("per_turn_limit").notNull().default(2),
    perSessionLimit: integer("per_session_limit").notNull().default(5),
    updatedBy: uuid("updated_by"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [unique("policy_block_settings_tenant_uniq").on(t.tenantId)],
)
