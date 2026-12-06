import { pgTable, uuid, varchar, text, integer, bigint, jsonb, timestamp, index } from "drizzle-orm/pg-core"
import { sql } from "drizzle-orm"
import { tenantTable } from "./tenant.sql"
import { userTable } from "./user.sql"

export const sharedSessionTable = pgTable(
  "shared_session",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenantTable.id, { onDelete: "cascade" }),
    sharedByUserId: uuid("shared_by_user_id")
      .notNull()
      .references(() => userTable.id, { onDelete: "cascade" }),
    sharedByEmail: varchar("shared_by_email", { length: 320 }).notNull(),
    title: varchar("title", { length: 500 }).notNull(),
    tag: varchar("tag", { length: 100 }),
    exportedAt: bigint("exported_at", { mode: "number" }).notNull(),
    bundleSize: integer("bundle_size").notNull(),
    totalMessages: integer("total_messages").notNull().default(0),
    totalParts: integer("total_parts").notNull().default(0),
    toolCalls: integer("tool_calls").notNull().default(0),
    duration: integer("duration").notNull().default(0),
    filesModified: jsonb("files_modified").notNull().default([]),
    bundle: jsonb("bundle"),
    bundleEnc: text("bundle_enc"),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("shared_session_tenant_idx").on(t.tenantId),
    index("shared_session_tag_idx").on(t.tenantId, t.tag),
    index("shared_session_active_tenant_idx")
      .on(t.tenantId)
      .where(sql`${t.revokedAt} IS NULL`),
  ],
)
