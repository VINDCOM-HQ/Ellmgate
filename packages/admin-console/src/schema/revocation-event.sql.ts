import { bigint, index, pgTable, timestamp, uuid, varchar } from "drizzle-orm/pg-core"
import { tenantTable } from "./tenant.sql"

export const BOT_REVOCATION_KINDS = ["bot_host", "bot_replica", "bot_epoch", "user_offboarded"] as const

export const botRevocationEventTable = pgTable(
  "bot_revocation_event",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenantTable.id, { onDelete: "cascade" }),
    kind: varchar("kind", { length: 16, enum: BOT_REVOCATION_KINDS }).notNull(),
    botHostId: uuid("bot_host_id"),
    replicaId: uuid("replica_id"),
    keyThumbprint: varchar("key_thumbprint", { length: 43 }),
    userId: uuid("user_id"),
    epoch: bigint("epoch", { mode: "number" }),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("bot_revocation_event_feed_idx").on(table.tenantId, table.occurredAt, table.id)],
)
