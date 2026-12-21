import { pgTable, uuid, varchar, boolean, timestamp, text, foreignKey, index, unique } from "drizzle-orm/pg-core"
import { tenantTable } from "./tenant.sql"
import { integrationAccessKeyTable } from "./integration-access-key.sql"

export const GATEWAY_MCP_TOOL_ALLOWLIST_POLICY_VERSION = "mcp-allowlist-v1" as const

export const gatewayMcpToolAllowlistCapabilityKinds = ["mcp_tool", "function_tool", "client_function"] as const

export type GatewayMcpToolAllowlistCapabilityKind = (typeof gatewayMcpToolAllowlistCapabilityKinds)[number]

export const gatewayMcpToolAllowlistTable = pgTable(
  "gateway_mcp_tool_allowlist",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenantTable.id, { onDelete: "cascade" }),
    integrationAccessKeyId: uuid("integration_access_key_id")
      .notNull()
      .references(() => integrationAccessKeyTable.id, { onDelete: "cascade" }),
    capabilityKind: text("capability_kind").notNull().$type<GatewayMcpToolAllowlistCapabilityKind>(),
    capabilityNameNormalised: varchar("capability_name_normalised", { length: 128 }).notNull(),
    isAllowed: boolean("is_allowed").notNull().default(true),
    enabled: boolean("enabled").notNull().default(true),
    policyVersion: text("policy_version").notNull().default(GATEWAY_MCP_TOOL_ALLOWLIST_POLICY_VERSION),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    foreignKey({
      name: "gateway_mcp_tool_allowlist_scoped_key_fk",
      columns: [table.tenantId, table.integrationAccessKeyId],
      foreignColumns: [integrationAccessKeyTable.tenantId, integrationAccessKeyTable.id],
    }).onDelete("cascade"),
    unique("gateway_mcp_tool_allowlist_tenant_key_cap_uniq").on(
      table.tenantId,
      table.integrationAccessKeyId,
      table.capabilityKind,
      table.capabilityNameNormalised,
    ),
    index("gateway_mcp_tool_allowlist_tenant_key_idx").on(table.tenantId, table.integrationAccessKeyId),
    index("gateway_mcp_tool_allowlist_tenant_key_enabled_idx").on(
      table.tenantId,
      table.integrationAccessKeyId,
      table.enabled,
      table.isAllowed,
    ),
  ],
)
