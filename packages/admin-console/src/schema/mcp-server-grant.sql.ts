import {
  pgTable,
  uuid,
  varchar,
  boolean,
  integer,
  timestamp,
  text,
  index,
  uniqueIndex,
  foreignKey,
} from "drizzle-orm/pg-core"
import { sql } from "drizzle-orm"
import { tenantTable } from "./tenant.sql"
import { userTable } from "./user.sql"
import { roleTable } from "./role.sql"
import { departmentTable } from "./department.sql"
import { agentPersonaTable } from "./agent-persona.sql"
import { integrationAccessKeyTable } from "./integration-access-key.sql"
import { mcpServerTable } from "./mcp-server.sql"
import { MCP_GRANT_POLICY_VERSION, type McpGrantEffect, type McpPrincipalType } from "./mcp-shared.sql"

export const mcpServerGrantTable = pgTable(
  "mcp_server_grant",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenantTable.id, { onDelete: "cascade" }),
    mcpServerId: uuid("mcp_server_id").notNull(),
    principalType: text("principal_type").$type<McpPrincipalType>().notNull(),
    principalUserId: uuid("principal_user_id").references(() => userTable.id, { onDelete: "cascade" }),
    principalRoleId: uuid("principal_role_id").references(() => roleTable.id, { onDelete: "cascade" }),
    principalDepartmentId: uuid("principal_department_id").references(() => departmentTable.id, {
      onDelete: "cascade",
    }),
    principalAgentPersonaId: uuid("principal_agent_persona_id").references(() => agentPersonaTable.id, {
      onDelete: "cascade",
    }),
    principalIntegrationAccessKeyId: uuid("principal_integration_access_key_id").references(
      () => integrationAccessKeyTable.id,
      { onDelete: "cascade" },
    ),
    effect: text("effect").$type<McpGrantEffect>().notNull(),
    pinnedCatalogueHash: varchar("pinned_catalogue_hash", { length: 64 }).notNull(),
    pinnedCatalogueVersion: integer("pinned_catalogue_version").notNull(),
    enabled: boolean("enabled").notNull().default(true),
    policyVersion: text("policy_version").notNull().default(MCP_GRANT_POLICY_VERSION),
    reason: varchar("reason", { length: 512 }),
    createdBy: uuid("created_by").references(() => userTable.id, { onDelete: "set null" }),
    createdByEmail: varchar("created_by_email", { length: 320 }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    foreignKey({
      name: "mcp_server_grant_server_fk",
      columns: [table.tenantId, table.mcpServerId],
      foreignColumns: [mcpServerTable.tenantId, mcpServerTable.id],
    }).onDelete("cascade"),
    uniqueIndex("mcp_server_grant_scope_uniq").on(
      table.tenantId,
      table.mcpServerId,
      table.principalType,
      sql`coalesce(${table.principalUserId}::text, ${table.principalRoleId}::text, ${table.principalDepartmentId}::text, ${table.principalAgentPersonaId}::text, ${table.principalIntegrationAccessKeyId}::text, '-')`,
    ),
    index("mcp_server_grant_user_idx").on(table.tenantId, table.principalUserId),
    index("mcp_server_grant_role_idx").on(table.tenantId, table.principalRoleId),
    index("mcp_server_grant_dept_idx").on(table.tenantId, table.principalDepartmentId),
    index("mcp_server_grant_persona_idx").on(table.tenantId, table.principalAgentPersonaId),
    index("mcp_server_grant_key_idx").on(table.tenantId, table.principalIntegrationAccessKeyId),
    index("mcp_server_grant_server_idx").on(table.tenantId, table.mcpServerId, table.effect),
  ],
)
