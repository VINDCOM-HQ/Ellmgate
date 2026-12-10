import {
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
  varchar,
} from "drizzle-orm/pg-core"
import { sql } from "drizzle-orm"
import { tenantTable } from "./tenant.sql"
import { userTable } from "./user.sql"

export const sessionExportTable = pgTable(
  "session_export",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenantTable.id, { onDelete: "cascade" }),
    ownerUserId: uuid("owner_user_id")
      .notNull()
      .references(() => userTable.id, { onDelete: "cascade" }),
    origin: varchar("origin", { length: 16 }).notNull().default("engine"),
    purpose: varchar("purpose", { length: 16 }).notNull().default("colleague"),
    titleEnc: text("title_enc").notNull(),
    tag: varchar("tag", { length: 64 }),
    formatVersion: integer("format_version").notNull().default(2),
    contentEnc: text("content_enc"),
    contentSha256: varchar("content_sha256", { length: 64 }),
    bundleBytes: integer("bundle_bytes").notNull().default(0),
    messageCount: integer("message_count").notNull().default(0),
    partCount: integer("part_count").notNull().default(0),
    toolCallCount: integer("tool_call_count").notNull().default(0),
    diffCount: integer("diff_count").notNull().default(0),
    producerSurface: varchar("producer_surface", { length: 16 }),
    producerVersion: varchar("producer_version", { length: 64 }),
    redactionCounts: jsonb("redaction_counts").$type<Record<string, number>>().notNull().default({}),
    injectionSuspected: boolean("injection_suspected").notNull().default(false),
    injectionTypes: jsonb("injection_types").$type<string[]>().notNull().default([]),
    idempotencyKey: varchar("idempotency_key", { length: 128 }),
    requestSha256: varchar("request_sha256", { length: 64 }),
    legalHold: boolean("legal_hold").notNull().default(false),
    legalHoldSetAt: timestamp("legal_hold_set_at", { withTimezone: true }),
    legalHoldSetBy: uuid("legal_hold_set_by"),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    revokedBy: uuid("revoked_by"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [
    index("session_export_tenant_owner_idx").on(t.tenantId, t.ownerUserId, t.createdAt),
    index("session_export_tenant_expiry_idx").on(t.tenantId, t.expiresAt),
    index("session_export_purge_idx").on(t.legalHold, t.expiresAt, t.revokedAt),
    uniqueIndex("session_export_idempotency_idx")
      .on(t.tenantId, t.ownerUserId, t.idempotencyKey)
      .where(sql`${t.idempotencyKey} IS NOT NULL`),
  ],
)

export const sessionExportGrantTable = pgTable(
  "session_export_grant",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenantTable.id, { onDelete: "cascade" }),
    exportId: uuid("export_id")
      .notNull()
      .references(() => sessionExportTable.id, { onDelete: "cascade" }),
    subjectType: varchar("subject_type", { length: 16 }).notNull(),
    subjectId: uuid("subject_id").notNull(),
    includeSubDepartments: boolean("include_sub_departments").notNull().default(false),
    access: varchar("access", { length: 16 }).notNull().default("view"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("session_export_grant_subject_uniq").on(t.exportId, t.subjectType, t.subjectId),
    index("session_export_grant_subject_idx").on(t.tenantId, t.subjectType, t.subjectId),
  ],
)

export const sessionExportPolicyTable = pgTable(
  "session_export_policy",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenantTable.id, { onDelete: "cascade" }),
    enabled: boolean("enabled").notNull().default(true),
    maxBundleBytes: integer("max_bundle_bytes").notNull().default(10_485_760),
    defaultTtlDays: integer("default_ttl_days").notNull().default(30),
    maxTtlDays: integer("max_ttl_days").notNull().default(90),
    allowedPurposes: jsonb("allowed_purposes").$type<string[]>().notNull().default(["colleague", "support"]),
    audienceUsers: boolean("audience_users").notNull().default(true),
    audienceRoles: boolean("audience_roles").notNull().default(true),
    audienceDepartments: boolean("audience_departments").notNull().default(true),
    audienceIncludeSubDepartments: boolean("audience_include_sub_departments").notNull().default(true),
    supportRoleIds: jsonb("support_role_ids").$type<string[]>().notNull().default([]),
    includeReasoning: boolean("include_reasoning").notNull().default(false),
    toolOutput: varchar("tool_output", { length: 16 }).notNull().default("truncated"),
    secretHandling: varchar("secret_handling", { length: 16 }).notNull().default("redact"),
    ownerCanDelete: boolean("owner_can_delete").notNull().default(true),
    adminContentAccess: varchar("admin_content_access", { length: 32 }).notNull().default("full"),
    ownerCanDownload: boolean("owner_can_download").notNull().default(true),
    updatedBy: uuid("updated_by"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [unique("session_export_policy_tenant_uniq").on(t.tenantId)],
)
