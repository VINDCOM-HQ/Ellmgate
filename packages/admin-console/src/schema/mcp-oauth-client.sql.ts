import {
  pgTable,
  uuid,
  varchar,
  boolean,
  timestamp,
  jsonb,
  text,
  index,
  uniqueIndex,
  unique,
} from "drizzle-orm/pg-core"
import { tenantTable } from "./tenant.sql"
import { userTable } from "./user.sql"
import type { McpClientRegistrationMode } from "./mcp-shared.sql"

export const mcpOauthClientTable = pgTable(
  "mcp_oauth_client",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenantTable.id, { onDelete: "cascade" }),
    label: varchar("label", { length: 128 }).notNull(),
    issuer: varchar("issuer", { length: 2048 }).notNull(),
    registrationMode: text("registration_mode").$type<McpClientRegistrationMode>().notNull().default("pre_registered"),
    clientId: varchar("client_id", { length: 2048 }).notNull(),
    clientSecretEnc: text("client_secret_enc"),
    clientSecretUpdatedAt: timestamp("client_secret_updated_at", { withTimezone: true }),
    tokenEndpointAuthMethod: varchar("token_endpoint_auth_method", { length: 64 })
      .notNull()
      .default("client_secret_post"),
    cimdDocumentUrl: varchar("cimd_document_url", { length: 2048 }),
    registrationAccessTokenEnc: text("registration_access_token_enc"),
    registrationClientUri: varchar("registration_client_uri", { length: 2048 }),
    redirectUri: varchar("redirect_uri", { length: 2048 }).notNull(),
    defaultScopes: jsonb("default_scopes").$type<string[]>().notNull().default([]),
    supportsRefreshToken: boolean("supports_refresh_token").notNull().default(true),
    supportsIdJag: boolean("supports_id_jag").notNull().default(false),
    enabled: boolean("enabled").notNull().default(true),
    createdBy: uuid("created_by").references(() => userTable.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    unique("mcp_oauth_client_tenant_id_uniq").on(table.tenantId, table.id),
    index("mcp_oauth_client_tenant_idx").on(table.tenantId),
    uniqueIndex("mcp_oauth_client_tenant_label_uniq").on(table.tenantId, table.label),
    index("mcp_oauth_client_tenant_issuer_idx").on(table.tenantId, table.issuer),
  ],
)
