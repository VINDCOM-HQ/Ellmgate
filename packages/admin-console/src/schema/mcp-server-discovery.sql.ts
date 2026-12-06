import {
  pgTable,
  uuid,
  varchar,
  integer,
  timestamp,
  jsonb,
  text,
  index,
  uniqueIndex,
  foreignKey,
} from "drizzle-orm/pg-core"
import { tenantTable } from "./tenant.sql"
import { userTable } from "./user.sql"
import { mcpServerTable } from "./mcp-server.sql"
import { MCP_PROTOCOL_VERSION, type McpDiscoveryStatus } from "./mcp-shared.sql"

export const mcpServerDiscoveryTable = pgTable(
  "mcp_server_discovery",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenantTable.id, { onDelete: "cascade" }),
    mcpServerId: uuid("mcp_server_id").notNull(),
    protocolVersion: varchar("protocol_version", { length: 32 }).notNull().default(MCP_PROTOCOL_VERSION),
    serverName: varchar("server_name", { length: 255 }),
    serverVersion: varchar("server_version", { length: 64 }),
    serverTitle: varchar("server_title", { length: 255 }),
    serverInstructions: text("server_instructions"),
    capabilityFlags: jsonb("capability_flags").$type<Record<string, unknown>>().notNull().default({}),
    discoveryStatus: text("discovery_status").$type<McpDiscoveryStatus>().notNull().default("pending"),
    discoveryCredentialMode: varchar("discovery_credential_mode", { length: 32 }).notNull().default("none"),
    observedByUserId: uuid("observed_by_user_id").references(() => userTable.id, { onDelete: "set null" }),
    catalogueHash: varchar("catalogue_hash", { length: 64 }),
    catalogueVersion: integer("catalogue_version").notNull().default(0),
    toolCount: integer("tool_count").notNull().default(0),
    approvedToolCount: integer("approved_tool_count").notNull().default(0),
    blockedToolCount: integer("blocked_tool_count").notNull().default(0),
    pendingToolCount: integer("pending_tool_count").notNull().default(0),
    driftedToolCount: integer("drifted_tool_count").notNull().default(0),
    lastSyncedAt: timestamp("last_synced_at", { withTimezone: true }),
    lastAttemptedAt: timestamp("last_attempted_at", { withTimezone: true }),
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }),
    consecutiveFailureCount: integer("consecutive_failure_count").notNull().default(0),
    syncError: varchar("sync_error", { length: 512 }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    foreignKey({
      name: "mcp_server_discovery_server_fk",
      columns: [table.tenantId, table.mcpServerId],
      foreignColumns: [mcpServerTable.tenantId, mcpServerTable.id],
    }).onDelete("cascade"),
    uniqueIndex("mcp_server_discovery_server_uniq").on(table.tenantId, table.mcpServerId),
    index("mcp_server_discovery_status_idx").on(table.tenantId, table.discoveryStatus),
    index("mcp_server_discovery_next_attempt_idx").on(table.nextAttemptAt),
  ],
)
