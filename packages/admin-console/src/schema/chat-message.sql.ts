import { pgTable, uuid, varchar, integer, bigint, boolean, timestamp, index, foreignKey } from "drizzle-orm/pg-core"
import { tenantTable } from "./tenant.sql"
import { chatSessionTable } from "./chat-session.sql"

export const chatMessageTable = pgTable(
  "chat_message",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    sessionId: uuid("session_id")
      .notNull()
      .references(() => chatSessionTable.id, { onDelete: "cascade" }),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenantTable.id, { onDelete: "cascade" }),
    role: varchar("role", { length: 20 }).notNull(),
    agent: varchar("agent", { length: 128 }),
    modelProvider: varchar("model_provider", { length: 128 }),
    modelId: varchar("model_id", { length: 255 }),
    tokensInput: integer("tokens_input").notNull().default(0),
    tokensOutput: integer("tokens_output").notNull().default(0),
    tokensReasoning: integer("tokens_reasoning").notNull().default(0),
    tokensCacheRead: integer("tokens_cache_read").notNull().default(0),
    tokensCacheWrite: integer("tokens_cache_write").notNull().default(0),
    costMicroCents: bigint("cost_micro_cents", { mode: "number" }).notNull().default(0),
    finishReason: varchar("finish_reason", { length: 64 }),
    summary: boolean("summary").notNull().default(false),
    parentMessageId: uuid("parent_message_id"),
    mode: varchar("mode", { length: 32 }),
    sortKey: varchar("sort_key", { length: 32 }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    foreignKey({
      name: "chat_message_parent_message_id_fkey",
      columns: [table.parentMessageId],
      foreignColumns: [table.id],
    }).onDelete("set null"),
    index("chat_message_session_idx").on(table.sessionId),
    index("chat_message_sort_idx").on(table.sessionId, table.sortKey),
  ],
)
