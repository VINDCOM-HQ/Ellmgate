import { boolean, foreignKey, index, integer, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core"
import { tenantTable } from "./tenant.sql"
import { mcpServerTable } from "./mcp-server.sql"

export const mcpToolCallCaptureTable = pgTable(
  "mcp_tool_call_capture",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenantTable.id, { onDelete: "cascade" }),
    mcpServerId: uuid("mcp_server_id").notNull(),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
    recordedAt: timestamp("recorded_at", { withTimezone: true }).notNull().defaultNow(),
    retentionExpiresAt: timestamp("retention_expires_at", { withTimezone: true }).notNull(),
    toolName: text("tool_name").notNull(),
    wireName: text("wire_name").notNull(),
    surface: text("surface").notNull(),
    userId: uuid("user_id").notNull(),
    integrationKeyId: uuid("integration_key_id"),
    requestId: uuid("request_id"),
    sessionId: uuid("session_id"),
    outcome: text("outcome").notNull(),
    isError: boolean("is_error").notNull().default(false),
    durationMs: integer("duration_ms").notNull(),
    payloadsWithheld: boolean("payloads_withheld").notNull(),
    argumentsTruncated: boolean("arguments_truncated").notNull().default(false),
    resultTruncated: boolean("result_truncated").notNull().default(false),
    payloadEnc: text("payload_enc"),
  },
  (table) => [
    foreignKey({
      name: "mcp_tool_call_capture_server_fk",
      columns: [table.tenantId, table.mcpServerId],
      foreignColumns: [mcpServerTable.tenantId, mcpServerTable.id],
    }).onDelete("cascade"),
    index("mcp_tool_call_capture_server_time_idx").on(
      table.tenantId,
      table.mcpServerId,
      table.occurredAt.desc(),
      table.id.desc(),
    ),
    index("mcp_tool_call_capture_retention_idx").on(table.retentionExpiresAt),
  ],
)
