import { pgTable, uuid, varchar, timestamp, jsonb, boolean, index, uniqueIndex } from "drizzle-orm/pg-core"
import { tenantTable } from "./tenant.sql"
import { userTable } from "./user.sql"
import { agentRegistrationTable } from "./agent-registration.sql"

export const shadowAiFindingTable = pgTable(
  "shadow_ai_finding",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenantTable.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => userTable.id, { onDelete: "cascade" }),
    agentId: uuid("agent_id").references(() => agentRegistrationTable.id, { onDelete: "cascade" }),
    hostname: varchar("hostname", { length: 255 }).notNull(),
    platform: varchar("platform", { length: 16 }).notNull(),
    enrollmentId: uuid("enrollment_id"),
    catalogueVersion: varchar("catalogue_version", { length: 32 }),
    sources: jsonb("sources").$type<string[]>().notNull().default([]),
    truncated: boolean("truncated").notNull().default(false),
    findings: jsonb("findings").$type<unknown[]>().notNull().default([]),
    lastScannedAt: timestamp("last_scanned_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    index("shadow_ai_tenant_idx").on(table.tenantId),
    index("shadow_ai_user_idx").on(table.userId),
    uniqueIndex("shadow_ai_tenant_user_host_idx").on(table.tenantId, table.userId, table.hostname),
  ],
)
