import { pgTable, uuid, varchar, text, jsonb, timestamp, index } from "drizzle-orm/pg-core"
import { tenantTable } from "./tenant.sql"
import { chatSessionTable } from "./chat-session.sql"
import { chatMessageTable } from "./chat-message.sql"

export const chatMessagePartTable = pgTable(
  "chat_message_part",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    messageId: uuid("message_id")
      .notNull()
      .references(() => chatMessageTable.id, { onDelete: "cascade" }),
    sessionId: uuid("session_id")
      .notNull()
      .references(() => chatSessionTable.id, { onDelete: "cascade" }),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenantTable.id, { onDelete: "cascade" }),
    type: varchar("type", { length: 32 }).notNull(),
    content: text("content"),
    metadata: jsonb("metadata").$type<Record<string, unknown>>(),
    sortKey: varchar("sort_key", { length: 32 }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("chat_part_message_idx").on(table.messageId), index("chat_part_session_idx").on(table.sessionId)],
)
