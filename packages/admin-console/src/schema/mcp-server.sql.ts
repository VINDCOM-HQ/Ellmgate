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
import { tenantTable } from "./tenant.sql"
import { userTable } from "./user.sql"
import { mcpOauthClientTable } from "./mcp-oauth-client.sql"
import type { McpApprovalState, McpCredentialMode, McpHealthStatus } from "./mcp-shared.sql"

export const mcpServerTable = pgTable(
  "mcp_server",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenantTable.id, { onDelete: "cascade" }),
    name: varchar("name", { length: 128 }).notNull(),
    slug: varchar("slug", { length: 64 }).notNull().default(""),
    originalName: varchar("original_name", { length: 128 }),
    originalType: varchar("original_type", { length: 32 }),
    archivedReason: varchar("archived_reason", { length: 128 }),
    description: varchar("description", { length: 512 }),
    type: varchar("type", { length: 32 }).notNull().default("remote"),
    command: jsonb("command").$type<string[]>().notNull().default([]),
    args: jsonb("args").$type<string[]>().notNull().default([]),
    env: jsonb("env").$type<Record<string, string>>().notNull().default({}),
    secretsEnc: text("secrets_enc"),
    headersEnc: text("headers_enc"),
    url: varchar("url", { length: 2048 }),
    enabled: boolean("enabled").notNull().default(true),

    tenantCredentialEnc: text("tenant_credential_enc"),
    tenantCredentialHeader: varchar("tenant_credential_header", { length: 128 }).notNull().default("Authorization"),
    tenantCredentialScheme: varchar("tenant_credential_scheme", { length: 32 }).notNull().default("Bearer"),
    tenantCredentialUpdatedAt: timestamp("tenant_credential_updated_at", { withTimezone: true }),
    tenantCredentialUpdatedBy: uuid("tenant_credential_updated_by").references(() => userTable.id, {
      onDelete: "set null",
    }),

    credentialMode: text("credential_mode").$type<McpCredentialMode>().notNull().default("none"),
    previousCredentialMode: text("previous_credential_mode").$type<McpCredentialMode>(),
    credentialModeChangedAt: timestamp("credential_mode_changed_at", { withTimezone: true }),
    credentialModeChangedBy: uuid("credential_mode_changed_by").references(() => userTable.id, {
      onDelete: "set null",
    }),

    oauthClientId: uuid("oauth_client_id"),
    resourceIndicator: varchar("resource_indicator", { length: 2048 }),
    resourceIndicatorSource: varchar("resource_indicator_source", { length: 32 }),
    requestedScopes: jsonb("requested_scopes").$type<string[]>().notNull().default([]),
    allowDcr: boolean("allow_dcr").notNull().default(false),

    approvalState: text("approval_state").$type<McpApprovalState>().notNull().default("approved"),
    approvedBy: uuid("approved_by").references(() => userTable.id, { onDelete: "set null" }),
    approvedByEmail: varchar("approved_by_email", { length: 320 }),
    approvedAt: timestamp("approved_at", { withTimezone: true }),
    suspendedReason: varchar("suspended_reason", { length: 512 }),

    healthStatus: text("health_status").$type<McpHealthStatus>().notNull().default("unknown"),
    healthErrorCode: varchar("health_error_code", { length: 64 }),
    healthCheckedAt: timestamp("health_checked_at", { withTimezone: true }),
    healthLatencyMs: integer("health_latency_ms"),
    healthConsecutiveFailures: integer("health_consecutive_failures").notNull().default(0),

    connectTimeoutMs: integer("connect_timeout_ms").notNull().default(30_000),
    toolCallTimeoutMs: integer("tool_call_timeout_ms").notNull().default(30_000),
    annotationTrust: varchar("annotation_trust", { length: 16 }).notNull().default("untrusted"),
    capturePayloads: boolean("capture_payloads").notNull().default(false),
    userTokenMaxCacheMsOverride: integer("user_token_max_cache_ms_override"),

    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    foreignKey({
      name: "mcp_server_oauth_client_fk",
      columns: [table.tenantId, table.oauthClientId],
      foreignColumns: [mcpOauthClientTable.tenantId, mcpOauthClientTable.id],
    }).onDelete("restrict"),
    unique("mcp_server_tenant_id_uniq").on(table.tenantId, table.id),
    index("mcp_server_tenant_idx").on(table.tenantId),
    index("mcp_server_tenant_name_idx").on(table.tenantId, table.name),
    uniqueIndex("mcp_server_tenant_name_uniq").on(table.tenantId, table.name),
    uniqueIndex("mcp_server_tenant_slug_uniq").on(table.tenantId, table.slug),
    index("mcp_server_tenant_mode_idx").on(table.tenantId, table.credentialMode),
    index("mcp_server_tenant_approval_idx").on(table.tenantId, table.approvalState, table.enabled),
    index("mcp_server_oauth_client_idx").on(table.oauthClientId),
  ],
)
