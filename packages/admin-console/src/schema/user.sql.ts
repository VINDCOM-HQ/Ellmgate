import {
  pgTable,
  uuid,
  varchar,
  boolean,
  timestamp,
  text,
  index,
  integer,
  jsonb,
  uniqueIndex,
  type AnyPgColumn,
} from "drizzle-orm/pg-core"
import { sql } from "drizzle-orm"
import { tenantTable } from "./tenant.sql"

export const userTable = pgTable(
  "user",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenantTable.id, { onDelete: "cascade" }),
    entraObjectId: text("entra_object_id").notNull(),
    idpUserId: text("idp_user_id").notNull(),
    email: varchar("email", { length: 320 }).notNull(),
    displayName: varchar("display_name", { length: 255 }).notNull(),
    authSource: varchar("auth_source", { length: 20 }).notNull().default("oidc"),
    passwordHash: text("password_hash"),
    isOwner: boolean("is_owner").notNull().default(false),
    mustChangePassword: boolean("must_change_password").notNull().default(false),
    temporaryPasswordExpiresAt: timestamp("temporary_password_expires_at", { withTimezone: true }),
    passwordResetAt: timestamp("password_reset_at", { withTimezone: true }),
    passwordResetBy: varchar("password_reset_by", { length: 320 }),
    enabled: boolean("enabled").notNull().default(true),
    lastLoginAt: timestamp("last_login_at", { withTimezone: true }),
    lastInteractiveSignInAt: timestamp("last_interactive_sign_in_at", { withTimezone: true }),
    idpGroupsSnapshot: jsonb("idp_groups_snapshot").$type<string[]>(),
    idpGroupsSnapshotAt: timestamp("idp_groups_snapshot_at", { withTimezone: true }),
    isGuest: boolean("is_guest").notNull().default(false),
    suspendedAt: timestamp("suspended_at", { withTimezone: true }),
    suspendedBy: uuid("suspended_by").references((): AnyPgColumn => userTable.id, { onDelete: "set null" }),
    tokensValidAfter: timestamp("tokens_valid_after", { withTimezone: true }),
    credentialVersion: integer("credential_version").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    index("user_tenant_idx").on(table.tenantId),
    uniqueIndex("user_id_tenant_idx").on(table.id, table.tenantId),
    uniqueIndex("user_tenant_entra_idx").on(table.tenantId, table.entraObjectId),
    uniqueIndex("user_tenant_idp_user_idx").on(table.tenantId, table.idpUserId),
    uniqueIndex("user_tenant_single_local_owner_idx")
      .on(table.tenantId)
      .where(sql`${table.authSource} = 'local' AND ${table.isOwner} = true`),
    uniqueIndex("user_tenant_email_idx").on(table.tenantId, sql`lower(${table.email})`),
  ],
)
