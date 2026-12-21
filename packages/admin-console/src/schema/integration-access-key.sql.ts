import type { IntegrationAccessKey } from "@vindcom/platform-core/schemas/integration-access-key"
import {
  pgTable,
  uuid,
  varchar,
  boolean,
  timestamp,
  text,
  index,
  uniqueIndex,
  jsonb,
  integer,
  check,
  foreignKey,
} from "drizzle-orm/pg-core"
import { sql } from "drizzle-orm"
import { tenantTable } from "./tenant.sql"
import { userTable } from "./user.sql"
import { agentRegistrationTable } from "./agent-registration.sql"
import { integrationServiceAccountTable } from "./integration-service-account.sql"
import { integrationKeyApprovalTable } from "./integration-key-approval.sql"

export const integrationAccessKeyTable = pgTable(
  "integration_access_key",
  {
    id: uuid("id").primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenantTable.id, { onDelete: "cascade" }),
    actingUserId: uuid("acting_user_id")
      .notNull()
      .references(() => userTable.id, { onDelete: "cascade" }),
    assignedUserId: uuid("assigned_user_id").references(() => userTable.id, {
      onDelete: "restrict",
    }),
    serviceAccountId: uuid("service_account_id"),
    approvalId: uuid("approval_id"),
    agentRegistrationId: uuid("agent_registration_id").references(() => agentRegistrationTable.id, {
      onDelete: "set null",
    }),
    tokenHash: varchar("token_hash", { length: 128 }).notNull(),
    previousTokenHash: varchar("previous_token_hash", { length: 128 }),
    previousTokenExpiresAt: timestamp("previous_token_expires_at", { withTimezone: true }),
    selfRotationEnabled: boolean("self_rotation_enabled").notNull().default(false),
    rotationIntervalHours: integer("rotation_interval_hours"),
    rotationReceiptIdempotencyKey: varchar("rotation_receipt_idempotency_key", { length: 128 }),
    rotationReceiptOverlapSeconds: integer("rotation_receipt_overlap_seconds"),
    rotationReceiptTokenEnc: text("rotation_receipt_token_enc"),
    rotationReceiptExpiresAt: timestamp("rotation_receipt_expires_at", { withTimezone: true }),
    label: varchar("label", { length: 255 }).notNull(),
    roleIds: jsonb("role_ids").$type<string[]>().notNull().default([]),
    allowedModelIds: jsonb("allowed_model_ids").$type<string[]>().notNull().default([]),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    revoked: boolean("revoked").notNull().default(false),
    ipAllowlist: jsonb("ip_allowlist").$type<string[]>().notNull().default([]),
    mcpServerNames: jsonb("mcp_server_names").$type<string[]>().notNull().default([]),
    allowClientDeclaredTools: boolean("client_tools_enabled").notNull().default(true),
    clientExecutionRules: jsonb("client_execution_rules").$type<IntegrationAccessKey.ClientExecutionRules>().notNull().default([]),
    legacyAllowClientDeclaredTools: boolean("allow_client_declared_tools").notNull().default(false),
    legacyClientToolPolicyConfigured: boolean("client_tool_policy_configured").notNull().default(false),
    plantCanaryTokens: boolean("plant_canary_tokens").notNull().default(true),
    rateLimitRpm: integer("rate_limit_rpm"),
    createdBy: uuid("created_by").notNull(),
    createdByEmail: varchar("created_by_email", { length: 320 }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
    rotatedAt: timestamp("rotated_at", { withTimezone: true }),
  },
  (table) => [
    check("integration_client_execution_rules_valid", sql`jsonb_typeof(${table.clientExecutionRules}) = 'array' AND jsonb_array_length(${table.clientExecutionRules}) <= 32 AND octet_length(${table.clientExecutionRules}::text) <= 16384`),
    index("integration_access_key_tenant_idx").on(table.tenantId),
    uniqueIndex("integration_access_key_tenant_key_uidx").on(table.tenantId, table.id),
    uniqueIndex("integration_access_key_hash_idx").on(table.tokenHash),
    index("integration_access_key_expires_idx").on(table.expiresAt),
    index("integration_access_key_acting_user_idx").on(table.actingUserId),
    index("integration_access_key_assigned_user_idx").on(table.assignedUserId),
    index("integration_access_key_service_account_idx").on(table.tenantId, table.serviceAccountId),
    index("integration_access_key_approval_idx").on(table.tenantId, table.approvalId),
    index("integration_access_key_agent_reg_idx").on(table.agentRegistrationId),
    index("integration_access_key_previous_hash_idx")
      .on(table.previousTokenHash)
      .where(sql`${table.previousTokenHash} IS NOT NULL`),
    foreignKey({
      name: "integration_access_key_service_account_fk",
      columns: [table.tenantId, table.serviceAccountId, table.actingUserId],
      foreignColumns: [
        integrationServiceAccountTable.tenantId,
        integrationServiceAccountTable.id,
        integrationServiceAccountTable.actingUserId,
      ],
    }),
    check(
      "integration_access_key_service_account_owner_check",
      sql`${table.serviceAccountId} IS NULL OR ${table.assignedUserId} IS NULL`,
    ),
    foreignKey({
      name: "integration_access_key_approval_fk",
      columns: [table.tenantId, table.approvalId, table.assignedUserId],
      foreignColumns: [
        integrationKeyApprovalTable.tenantId,
        integrationKeyApprovalTable.id,
        integrationKeyApprovalTable.userId,
      ],
    }),
    check(
      "integration_access_key_approval_owner_check",
      sql`${table.approvalId} IS NULL OR (
        ${table.serviceAccountId} IS NULL AND ${table.assignedUserId} IS NOT NULL
        AND ${table.assignedUserId} = ${table.actingUserId}
      )`,
    ),
  ],
)
