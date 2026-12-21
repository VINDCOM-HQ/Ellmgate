import { pgTable, primaryKey, timestamp, uuid, varchar } from "drizzle-orm/pg-core"
import type { AgentHarness } from "@vindcom/platform-core/schemas/agent-harness"
import { tenantTable } from "./tenant.sql"

export const personaAvailabilityTable = pgTable(
  "persona_availability",
  {
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenantTable.id, { onDelete: "cascade" }),
    personaName: varchar("persona_name", { length: 128 }).notNull(),
    apps: varchar("apps", { length: 16 }).array().$type<AgentHarness.ClientApp[]>(),
    userIds: uuid("user_ids").array(),
    roleIds: uuid("role_ids").array(),
    departmentIds: uuid("department_ids").array(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [primaryKey({ columns: [table.tenantId, table.personaName] })],
)
