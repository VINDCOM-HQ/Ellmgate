import { index, jsonb, pgTable, text, timestamp, uniqueIndex, uuid, varchar } from "drizzle-orm/pg-core"
import { sql } from "drizzle-orm"
import { tenantTable } from "./tenant.sql"

export const CONFIG_SIGNING_KEY_STATUSES = ["active", "next", "retired"] as const
export type ConfigSigningKeyStatus = (typeof CONFIG_SIGNING_KEY_STATUSES)[number]

export type ConfigSigningKeyEndorsement = {
  kid: string
  publicKey: string
  endorsedBy: string
  sig: string
}

export const configSigningKeyTable = pgTable(
  "config_signing_key",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenantTable.id, { onDelete: "cascade" }),
    kid: varchar("kid", { length: 32 }).notNull(),
    publicKey: text("public_key").notNull(),
    privateKeyEnc: text("private_key_enc").notNull(),
    status: varchar("status", { length: 16 }).$type<ConfigSigningKeyStatus>().notNull(),
    endorsement: jsonb("endorsement").$type<ConfigSigningKeyEndorsement>(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    activatedAt: timestamp("activated_at", { withTimezone: true }),
    retiredAt: timestamp("retired_at", { withTimezone: true }),
  },
  (table) => [
    uniqueIndex("config_signing_key_kid_idx").on(table.kid),
    uniqueIndex("config_signing_key_one_active_idx")
      .on(table.tenantId)
      .where(sql`${table.status} = 'active'`),
    uniqueIndex("config_signing_key_one_next_idx")
      .on(table.tenantId)
      .where(sql`${table.status} = 'next'`),
    index("config_signing_key_tenant_created_idx").on(table.tenantId, table.createdAt),
  ],
)
