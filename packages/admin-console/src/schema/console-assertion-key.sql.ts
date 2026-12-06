import { sql } from "drizzle-orm"
import { index, jsonb, pgTable, text, timestamp, uniqueIndex, uuid, varchar } from "drizzle-orm/pg-core"
import { tenantTable } from "./tenant.sql"

export const CONSOLE_ASSERTION_KEY_STATUSES = ["active", "next", "retired"] as const
export type ConsoleAssertionKeyStatus = (typeof CONSOLE_ASSERTION_KEY_STATUSES)[number]

export const consoleAssertionKeyTable = pgTable(
  "console_assertion_key",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenantTable.id, { onDelete: "cascade" }),
    kid: varchar("kid", { length: 64 }).notNull(),
    publicJwk: jsonb("public_jwk").notNull(),
    privateKeyEnc: text("private_key_enc").notNull(),
    status: varchar("status", { length: 16 }).$type<ConsoleAssertionKeyStatus>().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    activatedAt: timestamp("activated_at", { withTimezone: true }),
    retiredAt: timestamp("retired_at", { withTimezone: true }),
  },
  (table) => [
    uniqueIndex("console_assertion_key_kid_idx").on(table.kid),
    uniqueIndex("console_assertion_key_one_active_idx")
      .on(table.tenantId)
      .where(sql`${table.status} = 'active'`),
    uniqueIndex("console_assertion_key_one_next_idx")
      .on(table.tenantId)
      .where(sql`${table.status} = 'next'`),
    index("console_assertion_key_tenant_created_idx").on(table.tenantId, table.createdAt),
  ],
)
