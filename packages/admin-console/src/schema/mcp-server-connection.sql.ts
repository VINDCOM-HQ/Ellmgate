import { pgTable, uuid, varchar, integer, timestamp, text, index, uniqueIndex, foreignKey } from "drizzle-orm/pg-core"
import { sql } from "drizzle-orm"
import { tenantTable } from "./tenant.sql"
import { userTable } from "./user.sql"
import { mcpServerTable } from "./mcp-server.sql"
import type { McpHealthStatus } from "./mcp-shared.sql"

export const mcpServerConnectionTable = pgTable(
  "mcp_server_connection",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenantTable.id, { onDelete: "cascade" }),
    mcpServerId: uuid("mcp_server_id").notNull(),
    userId: uuid("user_id")
      .notNull()
      .references(() => userTable.id, { onDelete: "cascade" }),
    plane: varchar("plane", { length: 16 }).notNull(),
    instanceId: varchar("instance_id", { length: 64 }).notNull(),
    workspaceLabel: varchar("workspace_label", { length: 128 }),
    healthStatus: text("health_status").$type<McpHealthStatus>().notNull().default("connected"),
    toolCallCount: integer("tool_call_count").notNull().default(0),
    connectedAt: timestamp("connected_at", { withTimezone: true }).notNull().defaultNow(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull().defaultNow(),
    disconnectRequestedAt: timestamp("disconnect_requested_at", { withTimezone: true }),
    disconnectReason: varchar("disconnect_reason", { length: 64 }),
    disconnectedAt: timestamp("disconnected_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    foreignKey({
      name: "mcp_server_connection_server_fk",
      columns: [table.tenantId, table.mcpServerId],
      foreignColumns: [mcpServerTable.tenantId, mcpServerTable.id],
    }).onDelete("cascade"),
    uniqueIndex("mcp_server_connection_instance_uniq").on(
      table.tenantId,
      table.mcpServerId,
      table.userId,
      table.instanceId,
    ),
    index("mcp_server_connection_live_idx")
      .on(table.tenantId, table.mcpServerId)
      .where(sql`${table.disconnectedAt} IS NULL`),
    index("mcp_server_connection_sweep_idx").on(table.lastSeenAt),
    index("mcp_server_connection_user_idx").on(table.tenantId, table.userId),
  ],
)
