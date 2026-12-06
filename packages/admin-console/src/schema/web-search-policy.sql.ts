import { pgTable, uuid, varchar, boolean, timestamp, jsonb, unique } from "drizzle-orm/pg-core"
import { tenantTable } from "./tenant.sql"

export const webSearchPolicyTable = pgTable(
  "web_search_policy",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenantTable.id, { onDelete: "cascade" }),
    mode: varchar("mode", { length: 20 }).notNull().default("blocklist"),
    blockedDomains: jsonb("blocked_domains").$type<string[]>().notNull().default([]),
    blockedCategories: jsonb("blocked_categories").$type<string[]>().notNull().default([]),
    allowedDomains: jsonb("allowed_domains").$type<string[]>().notNull().default([]),
    enabled: boolean("enabled").notNull().default(true),
    enforcement: varchar("enforcement", { length: 20 }).notNull().default("enforce"),
    recordSearchTerms: boolean("record_search_terms").notNull().default(false),
    allowLocalServices: boolean("allow_local_services").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [unique("web_search_policy_tenant_uniq").on(t.tenantId)],
)
