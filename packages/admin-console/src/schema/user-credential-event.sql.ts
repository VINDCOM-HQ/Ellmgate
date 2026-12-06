import { sql } from "drizzle-orm"
import { check, index, integer, pgTable, timestamp, uuid } from "drizzle-orm/pg-core"
import { tenantTable } from "./tenant.sql"
import { userTable } from "./user.sql"

export const userCredentialEventTable = pgTable(
  "user_credential_event",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenantTable.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => userTable.id, { onDelete: "cascade" }),
    credentialVersion: integer("credential_version").notNull(),
    tokensValidAfter: timestamp("tokens_valid_after", { withTimezone: true }),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("user_credential_event_feed_idx").on(table.tenantId, table.occurredAt, table.id),
    index("user_credential_event_user_idx").on(table.userId),
    check("user_credential_event_version_check", sql`${table.credentialVersion} > 0`),
  ],
)
