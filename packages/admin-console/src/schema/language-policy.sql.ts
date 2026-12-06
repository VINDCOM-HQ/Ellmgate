import { boolean, jsonb, pgTable, text, timestamp, unique, uuid, varchar } from "drizzle-orm/pg-core"
import { tenantTable } from "./tenant.sql"

export const languagePolicyTable = pgTable(
  "language_policy",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenantTable.id, { onDelete: "cascade" }),
    language: varchar("language", { length: 35 }).notNull().default("en-US"),
    spelling: varchar("spelling", { length: 8 }),
    formality: varchar("formality", { length: 16 }).notNull().default("neutral"),
    forbiddenCharacters: jsonb("forbidden_characters").$type<string[]>().notNull().default([]),
    forbiddenPhrases: jsonb("forbidden_phrases").$type<string[]>().notNull().default([]),
    styleGuide: text("style_guide").notNull().default(""),
    enabled: boolean("enabled").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [unique("language_policy_tenant_uniq").on(t.tenantId)],
)
