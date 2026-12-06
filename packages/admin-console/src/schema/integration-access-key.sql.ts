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
} from "drizzle-orm/pg-core"
import { sql } from "drizzle-orm"
import { tenantTable } from "./tenant.sql"
import { userTable } from "./user.sql"
import { agentRegistrationTable } from "./agent-registration.sql"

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
    allowClientDeclaredTools: boolean("allow_client_declared_tools").notNull().default(false),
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
    index("integration_access_key_tenant_idx").on(table.tenantId),
    uniqueIndex("integration_access_key_hash_idx").on(table.tokenHash),
    index("integration_access_key_expires_idx").on(table.expiresAt),
    index("integration_access_key_acting_user_idx").on(table.actingUserId),
    index("integration_access_key_assigned_user_idx").on(table.assignedUserId),
    index("integration_access_key_agent_reg_idx").on(table.agentRegistrationId),
    index("integration_access_key_previous_hash_idx")
      .on(table.previousTokenHash)
      .where(sql`${table.previousTokenHash} IS NOT NULL`),
  ],
)
