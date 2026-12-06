import { pgTable, uuid, varchar, timestamp, index } from "drizzle-orm/pg-core"
import { tenantTable } from "./tenant.sql"
import { userTable } from "./user.sql"

export const chatSessionTable = pgTable(
  "chat_session",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenantTable.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => userTable.id, { onDelete: "cascade" }),
    authSessionId: varchar("auth_session_id", { length: 64 }),
    title: varchar("title", { length: 500 }).notNull().default("New chat"),
    parentId: uuid("parent_id"),
    modelProvider: varchar("model_provider", { length: 128 }),
    modelId: varchar("model_id", { length: 255 }),
    persona: varchar("persona", { length: 128 }),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    lastCompactedAt: timestamp("last_compacted_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    index("chat_session_tenant_idx").on(table.tenantId),
    index("chat_session_user_idx").on(table.tenantId, table.userId),
    index("chat_session_updated_idx").on(table.tenantId, table.userId, table.updatedAt),
    index("chat_session_auth_session_idx").on(table.tenantId, table.userId, table.authSessionId),
  ],
)
