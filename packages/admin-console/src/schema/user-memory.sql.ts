import { pgTable, uuid, varchar, text, real, integer, timestamp, index, unique } from "drizzle-orm/pg-core"
import { tenantTable } from "./tenant.sql"
import { userTable } from "./user.sql"

export const userMemoryTable = pgTable(
  "user_memory",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenantTable.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => userTable.id, { onDelete: "cascade" }),
    content: text("content").notNull(),
    category: varchar("category", { length: 64 }).notNull().default("context"),
    source: varchar("source", { length: 64 }).notNull().default("inferred"),
    confidence: real("confidence").notNull().default(1.0),
    accessCount: integer("access_count").notNull().default(0),
    lastAccessedAt: timestamp("last_accessed_at", { withTimezone: true }),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    index("user_memory_tenant_user_idx").on(table.tenantId, table.userId),
    index("user_memory_category_idx").on(table.tenantId, table.userId, table.category),
  ],
)

export const userBehaviourProfileTable = pgTable(
  "user_behaviour_profile",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenantTable.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => userTable.id, { onDelete: "cascade" }),
    expertiseLevel: varchar("expertise_level", { length: 32 }),
    preferredResponseStyle: varchar("preferred_response_style", { length: 32 }),
    domainKeywords: text("domain_keywords").array().notNull().default([]),
    totalSessions: integer("total_sessions").notNull().default(0),
    lastSessionAt: timestamp("last_session_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    unique("user_behaviour_profile_tenant_id_user_id_key").on(table.tenantId, table.userId),
    index("user_behaviour_profile_tenant_user_idx").on(table.tenantId, table.userId),
  ],
)
