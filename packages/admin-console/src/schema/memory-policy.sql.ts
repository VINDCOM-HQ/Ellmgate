import { boolean, integer, jsonb, pgTable, smallint, timestamp, unique, uuid } from "drizzle-orm/pg-core"
import { tenantTable } from "./tenant.sql"

export const memoryPolicyTable = pgTable(
  "memory_policy",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenantTable.id, { onDelete: "cascade" }),
    enabled: boolean("enabled").notNull().default(false),
    retentionDays: integer("retention_days").notNull().default(0),
    maxFactsPerWorkspace: integer("max_facts_per_workspace").notNull().default(0),
    disallowedHalls: jsonb("disallowed_halls").$type<string[]>().notNull().default([]),
    digestTokens: smallint("digest_tokens").notNull().default(200),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [unique("memory_policy_tenant_uniq").on(t.tenantId)],
)
