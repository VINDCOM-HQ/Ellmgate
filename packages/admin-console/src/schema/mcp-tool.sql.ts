import {
  foreignKey,
  pgTable,
  uuid,
  varchar,
  boolean,
  integer,
  timestamp,
  jsonb,
  text,
  index,
  uniqueIndex,
  unique,
} from "drizzle-orm/pg-core"
import { sql } from "drizzle-orm"
import { tenantTable } from "./tenant.sql"
import { userTable } from "./user.sql"
import { mcpServerTable } from "./mcp-server.sql"
import type { McpCapabilityType, McpToolApprovalState, McpToolSeverity } from "./mcp-shared.sql"

export const mcpToolTable = pgTable(
  "mcp_tool",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenantTable.id, { onDelete: "cascade" }),
    mcpServerId: uuid("mcp_server_id").notNull(),
    capabilityType: text("capability_type").$type<McpCapabilityType>().notNull().default("tool"),
    toolName: varchar("tool_name", { length: 128 }).notNull(),
    wireName: varchar("wire_name", { length: 200 }).notNull(),
    title: varchar("title", { length: 255 }),
    descriptionRaw: text("description_raw"),
    descriptionSanitised: text("description_sanitised"),
    inputSchema: jsonb("input_schema").$type<Record<string, unknown>>().notNull().default({}),
    outputSchema: jsonb("output_schema").$type<Record<string, unknown>>(),

    readOnlyHint: boolean("read_only_hint"),
    destructiveHint: boolean("destructive_hint"),
    idempotentHint: boolean("idempotent_hint"),
    openWorldHint: boolean("open_world_hint"),
    requiresUserInteraction: boolean("requires_user_interaction").notNull().default(false),
    annotationsRaw: jsonb("annotations_raw").$type<Record<string, unknown>>().notNull().default({}),
    severityOverride: text("severity_override").$type<McpToolSeverity>(),

    definitionHash: varchar("definition_hash", { length: 64 }).notNull(),
    descriptionHash: varchar("description_hash", { length: 64 }).notNull(),
    approvedDefinitionHash: varchar("approved_definition_hash", { length: 64 }),
    previousDefinitionHash: varchar("previous_definition_hash", { length: 64 }),
    driftDetectedAt: timestamp("drift_detected_at", { withTimezone: true }),
    driftKind: varchar("drift_kind", { length: 32 }),
    shadowingSuspected: boolean("shadowing_suspected").notNull().default(false),

    approvalState: text("approval_state").$type<McpToolApprovalState>().notNull().default("pending"),
    approvedBy: uuid("approved_by").references(() => userTable.id, { onDelete: "set null" }),
    approvedAt: timestamp("approved_at", { withTimezone: true }),

    firstSeenAt: timestamp("first_seen_at", { withTimezone: true }).notNull().defaultNow(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull().defaultNow(),
    removedAt: timestamp("removed_at", { withTimezone: true }),
    firstSeenCatalogueVersion: integer("first_seen_catalogue_version").notNull().default(0),
    discoverySource: varchar("discovery_source", { length: 32 }).notNull().default("admin_probe"),

    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    foreignKey({
      name: "mcp_tool_server_fk",
      columns: [table.tenantId, table.mcpServerId],
      foreignColumns: [mcpServerTable.tenantId, mcpServerTable.id],
    }).onDelete("cascade"),
    unique("mcp_tool_tenant_id_uniq").on(table.tenantId, table.id),
    uniqueIndex("mcp_tool_server_name_uniq").on(
      table.tenantId,
      table.mcpServerId,
      table.capabilityType,
      table.toolName,
    ),
    index("mcp_tool_live_idx")
      .on(table.tenantId, table.mcpServerId)
      .where(sql`${table.removedAt} IS NULL`),
    index("mcp_tool_drift_idx")
      .on(table.tenantId, table.driftDetectedAt)
      .where(sql`${table.driftDetectedAt} IS NOT NULL`),
    index("mcp_tool_approval_idx").on(table.tenantId, table.mcpServerId, table.approvalState),
  ],
)
